import { guardAiRoute } from '@/lib/rateLimit';
/**
 * Agent IA — construction autonome de cours et d'exercices
 */
import { generateText } from 'ai';
import { getModel, isAiConfigured } from '@/lib/ai/provider';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import {
  AGENT_PERFORMANCE_SUFFIX,
  AGENT_SYSTEM_PROMPT,
  buildContextBlock,
  detectAgentIntent,
  extractActionsFromResult,
  getEditorTools,
  hasExerciseActions,
  hasValidExerciseActions,
  hasRichStructureContent,
  hasValidStructureActions,
  listNotionsFromStructureActions,
  stepCountIs,
} from '@/lib/ai/editor-tools';

/** Vercel Pro: jusqu'à 300 s. Réserver une marge avant le hard kill. */
export const maxDuration = 300;
const VERCEL_BUDGET_MS = (maxDuration - 20) * 1000;
const RETRY_MIN_REMAINING_MS = 45_000;
const EXERCISE_PASS_MIN_MS = 40_000;
const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const FINAL_STATUS = ['completed', 'failed', 'cancelled'] as const;

type ToolChoice =
  | 'auto'
  | { type: 'tool'; toolName: 'create_structure' | 'create_exercise' };

type AgentAction = { type: string; data: unknown; status: string };
type PlannedStep = {
  id: string;
  type: 'structure' | 'exercise';
  title: string;
  status: 'pending' | 'done' | 'failed';
  actions: AgentAction[];
  error: string | null;
  dependsOn?: string;
  notionPaths?: Array<{ partTitle: string; chapterTitle: string; paraName: string; notionName: string }>;
};

function isObjectId(value: unknown): value is string {
  return typeof value === 'string' && OBJECT_ID_PATTERN.test(value);
}

async function getAuthenticatedUserId(req: Request): Promise<string | null> {
  const { extractTokenFromHeader, verifyToken } = await import('@/lib/auth');
  const token = extractTokenFromHeader(req.headers.get('Authorization'));
  const payload = token ? await verifyToken(token) : null;
  const userId = payload?.userId ? String(payload.userId) : null;
  return isObjectId(userId) ? userId : null;
}

async function assertProjectWriteAccess(
  userId: string,
  projectName?: string,
  projectId?: string,
): Promise<{ pr_name: string } | null> {
  if (!projectId && !projectName) return null;

  return prisma.project.findFirst({
    where: {
      ...(projectId ? { pr_id: projectId } : {}),
      ...(projectName ? { pr_name: projectName } : {}),
      OR: [
        { owner_id: userId },
        {
          invitations: {
            some: {
              guest_id: userId,
              invitation_state: 'Accepted',
              role: 'EDITOR',
            },
          },
        },
      ],
    },
    select: { pr_name: true },
  });
}

async function runAgentGeneration(
  messages: Array<{ role: 'user' | 'assistant'; content: string }>,
  context: Record<string, unknown>,
  options: {
    toolChoice?: ToolChoice;
    maxSteps?: number;
    timeoutMs?: number;
  } = {}
) {
  const timeoutMs = options.timeoutMs ?? VERCEL_BUDGET_MS;
  const maxSteps = options.maxSteps ?? 2;

  return generateText({
    model: getModel(),
    system: AGENT_SYSTEM_PROMPT + AGENT_PERFORMANCE_SUFFIX + buildContextBlock(context),
    messages,
    tools: getEditorTools(),
    toolChoice: options.toolChoice ?? 'auto',
    stopWhen: stepCountIs(maxSteps),
    maxOutputTokens: 6144,
    abortSignal: AbortSignal.timeout(timeoutMs),
  });
}

function remainingBudgetMs(startedAt: number): number {
  return Math.max(0, VERCEL_BUDGET_MS - (Date.now() - startedAt));
}

function normalizedTitle(value: unknown): string {
  return String(value || '').trim().toLocaleLowerCase();
}

function structureActionsForPart(actions: AgentAction[], partTitle: string): AgentAction[] {
  return actions.flatMap((action) => {
    if (action.type !== 'create_structure') return [];
    const data = action.data as { parts?: Array<Record<string, unknown>> } | null;
    const parts = (data?.parts || []).filter((part) => (
      normalizedTitle(part.title || part.part_title) === normalizedTitle(partTitle)
    ));
    return parts.length ? [{ ...action, data: { ...data, parts } }] : [];
  });
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error
    && (error.name === 'TimeoutError' || error.name === 'AbortError'
      || /timed out|timeout|aborted/i.test(error.message));
}

function stepFailureMessage(error: unknown): string {
  if (isTimeoutError(error)) return 'Le délai de génération de cette étape est dépassé.';
  return 'La génération de cette étape a échoué. Réessayez.';
}

function buildExercisePassPrompt(
  userPrompt: string,
  types: string[],
  notions: Array<{ partTitle: string; chapterTitle: string; paraName: string; notionName: string }>
): string {
  const typeList = types.length ? types.join(', ') : 'QCM, QRO, FILL_BLANKS';
  const notionLines = notions.length
    ? notions
        .map((n) => `- ${n.partTitle} › ${n.chapterTitle} › ${n.paraName} › ${n.notionName}`)
        .join('\n')
    : '- Utilise la notion du contexte actuel si disponible';

  return (
    `Génération d'exercices OBLIGATOIRE pour : "${userPrompt}".\n`
    + `Types demandés : ${typeList}.\n`
    + `Appelle create_exercise UNE FOIS par exercice (2 à 6 exercices).\n`
    + `Chaque exercice DOIT avoir notionPath avec les titres EXACTS ci-dessous :\n`
    + `${notionLines}\n`
    + `Rappels types :\n`
    + `- QCU : options[], un seul isCorrect:true\n`
    + `- QCM : options[], plusieurs isCorrect:true possibles\n`
    + `- QRO : question + expectedAnswer\n`
    + `- FILL_BLANKS : parameters.text avec ___ et parameters.blanks[{id,answer}]\n`
    + `Pas de create_structure dans ce passage.`
  );
}

export async function GET(req: Request) {
  const userId = await getAuthenticatedUserId(req);
  if (!userId) {
    return Response.json({ error: 'Authentification requise' }, { status: 401 });
  }

  const executionId = new URL(req.url).searchParams.get('executionId');
  if (!executionId) {
    return Response.json({ error: 'executionId requis' }, { status: 400 });
  }
  if (!isObjectId(executionId)) {
    return Response.json({ error: 'executionId invalide' }, { status: 400 });
  }

  const execution = await prisma.agentExecution.findUnique({ where: { id: executionId } });
  if (!execution) {
    return Response.json({ error: 'Exécution introuvable' }, { status: 404 });
  }
  if (execution.ownerId !== userId) {
    return Response.json({ error: 'Accès refusé' }, { status: 403 });
  }
  return Response.json({ execution });
}

export async function POST(req: Request) {
  const startedAt = Date.now();
  const blocked = await guardAiRoute(req, 'agent');
  if (blocked) return blocked;

  let body: any;

  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'Corps de requête invalide' }, { status: 400 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return Response.json({ error: 'Corps de requête invalide' }, { status: 400 });
  }

  try {
    const { messages, context } = body;

    if (['plan', 'approvePlan', 'runStep', 'cancel'].includes(body.operation)) {
      const ownerId = await getAuthenticatedUserId(req);
      if (!ownerId) {
        return Response.json({ error: 'Authentification requise' }, { status: 401 });
      }
      if (!body.executionId) {
        return Response.json({ error: 'executionId requis' }, { status: 400 });
      }
      if (!isObjectId(body.executionId)) {
        return Response.json({ error: 'executionId invalide' }, { status: 400 });
      }

      const execution = await prisma.agentExecution.findUnique({
        where: { id: body.executionId },
      });
      if (!execution) {
        return Response.json({ error: 'Exécution introuvable' }, { status: 404 });
      }
      if (execution.ownerId !== ownerId) {
        return Response.json({ error: 'Accès refusé' }, { status: 403 });
      }

      if (body.operation === 'plan') {
        if (typeof body.userText !== 'string' || !body.userText.trim()) {
          return Response.json({ error: 'userText invalide' }, { status: 400 });
        }
        const intent = detectAgentIntent(body.userText);
        const agentContext = context && typeof context === 'object' && !Array.isArray(context)
          ? context as Record<string, unknown>
          : {};
        let structureActions: AgentAction[] = [];

        if (intent.wantsCourse) {
          if (!isAiConfigured()) {
            return Response.json({ error: 'Configuration IA indisponible' }, { status: 503 });
          }
          const planResult = await runAgentGeneration(
            [{
              role: 'user',
              content: `Prépare le plan du cours demandé : "${body.userText}". `
                + 'Utilise create_structure uniquement comme brouillon de plan, sans écrire ni insérer dans le cours.',
            }],
            agentContext,
            { toolChoice: { type: 'tool', toolName: 'create_structure' }, maxSteps: 1 },
          );
          structureActions = extractActionsFromResult(planResult)
            .filter((action) => action.type === 'create_structure');
          if (!hasValidStructureActions(structureActions) || !hasRichStructureContent(structureActions)) {
            return Response.json({ error: 'Impossible de préparer un plan de cours valide.' }, { status: 502 });
          }
        }

        const plannedSteps: PlannedStep[] = [];
        const parts = structureActions.flatMap((action) => {
          const data = action.data as { parts?: Array<Record<string, unknown>> };
          return data.parts || [];
        });
        const exerciseNotions: Array<{
          stepId: string;
          partTitle: string;
          chapterTitle: string;
          paraName: string;
          notionName: string;
        }> = [];

        parts.forEach((part, index) => {
          const partTitle = String(part.title || part.part_title || '').trim();
          if (!partTitle) return;
          const structureStepId = `structure-${index + 1}`;
          plannedSteps.push({
            id: structureStepId,
            type: 'structure',
            title: partTitle,
            status: 'pending',
            actions: [],
            error: null,
          });
          const partActions = structureActionsForPart(structureActions, partTitle);
          for (const notion of listNotionsFromStructureActions(partActions)) {
            exerciseNotions.push({ stepId: structureStepId, ...notion });
          }
        });

        if (intent.wantsExercises) {
          if (intent.wantsCourse) {
            const structureSteps = plannedSteps.filter((step) => step.type === 'structure');
            for (const structureStep of structureSteps) {
              const notionPaths = exerciseNotions
                .filter((notion) => notion.stepId === structureStep.id)
                .map(({ stepId: _stepId, ...notion }) => notion);
              if (!notionPaths.length) continue;
              plannedSteps.push({
                id: `exercise-${structureStep.id}`,
                type: 'exercise',
                title: `Exercices pour ${structureStep.title}`,
                status: 'pending',
                actions: [],
                error: null,
                dependsOn: structureStep.id,
                notionPaths,
              });
            }
            if (!plannedSteps.some((step) => step.type === 'exercise')) {
              return Response.json({ error: 'Choisissez une notion' }, { status: 400 });
            }
          } else {
            const notionName = String(agentContext.notionName || '').trim();
            if (!notionName) {
              return Response.json({ error: 'Choisissez une notion' }, { status: 400 });
            }
            const notionPath = {
              partTitle: String(agentContext.partTitle || 'Partie'),
              chapterTitle: String(agentContext.chapterTitle || 'Chapitre'),
              paraName: String(agentContext.paraName || 'Paragraphe'),
              notionName,
            };
            plannedSteps.push({
              id: 'exercise-1',
              type: 'exercise',
              title: `Exercices pour ${notionName}`,
              status: 'pending',
              actions: [],
              error: null,
              notionPaths: [notionPath],
            });
          }
        }

        const updated = await prisma.agentExecution.update({
          where: { id: body.executionId },
          data: {
            prompt: body.userText,
            status: 'planning',
            currentStep: 0,
            steps: plannedSteps as unknown as Prisma.InputJsonValue,
            result: null,
            error: null,
            completedAt: null,
          },
        });
        return Response.json({ execution: updated, plan: plannedSteps });
      }

      if (body.operation === 'approvePlan') {
        if (execution.status !== 'planning') {
          return Response.json({ error: 'Le plan ne peut plus être approuvé.' }, { status: 409 });
        }
        const updated = await prisma.agentExecution.update({
          where: { id: body.executionId },
          data: { status: 'running', error: null, completedAt: null },
        });
        return Response.json({ execution: updated });
      }

      if (body.operation === 'cancel') {
        const updated = await prisma.agentExecution.update({
          where: { id: body.executionId },
          data: { status: 'cancelled', completedAt: new Date() },
        });
        return Response.json({ execution: updated });
      }

      const project = await assertProjectWriteAccess(ownerId, execution.projectName);
      if (!project) {
        return Response.json({ error: 'Accès refusé au projet' }, { status: 403 });
      }

      if (['planning', 'completed', 'cancelled'].includes(execution.status)) {
        return Response.json({ error: 'Cette exécution ne peut pas lancer d’étape.' }, { status: 409 });
      }
      if (!isAiConfigured()) {
        return Response.json({ error: 'Configuration IA indisponible' }, { status: 503 });
      }

      const steps = Array.isArray(execution.steps)
        ? execution.steps as unknown as PlannedStep[]
        : [];
      if (!Array.isArray(execution.steps)) {
        return Response.json({ error: 'Plan d’exécution invalide.' }, { status: 400 });
      }
      const stepIndex = steps.findIndex((step) => step.status !== 'done');
      const agentContext = context && typeof context === 'object' && !Array.isArray(context)
        ? context as Record<string, unknown>
        : {};
      let step: PlannedStep | undefined = stepIndex >= 0 ? steps[stepIndex] : undefined;

      if (step?.dependsOn) {
        const dependency = steps.find((candidate) => candidate.id === step?.dependsOn);
        if (!dependency || dependency.status !== 'done') {
          return Response.json({ error: 'L’étape prérequise doit être terminée avant les exercices.' }, { status: 409 });
        }
      }

      if (step) {
        let actions: AgentAction[] = [];
        let failureMessage: string | null = null;
        try {
          if (step.type === 'structure') {
            const structurePrompt = `Génère uniquement la partie "${step.title}" demandée par : "${execution.prompt}". `
              + 'Retourne une structure riche et valide, sans générer les autres parties.';
            const firstResult = await runAgentGeneration(
              [{ role: 'user', content: structurePrompt }],
              agentContext,
              { toolChoice: { type: 'tool', toolName: 'create_structure' }, maxSteps: 2 },
            );
            actions = structureActionsForPart(
              extractActionsFromResult(firstResult).filter((action) => action.type === 'create_structure'),
              step.title,
            );
            if (!hasValidStructureActions(actions) || !hasRichStructureContent(actions)) {
              const retryResult = await runAgentGeneration(
                [
                  { role: 'user', content: structurePrompt },
                  ...(firstResult.text ? [{ role: 'assistant' as const, content: firstResult.text }] : []),
                  {
                    role: 'user',
                    content: `Corrige uniquement la partie "${step.title}". Chaque notion doit avoir un contenu riche d’au moins 30 mots.`,
                  },
                ],
                agentContext,
                { toolChoice: { type: 'tool', toolName: 'create_structure' }, maxSteps: 2 },
              );
              actions = structureActionsForPart(
                extractActionsFromResult(retryResult).filter((action) => action.type === 'create_structure'),
                step.title,
              );
            }
            if (!hasValidStructureActions(actions) || !hasRichStructureContent(actions)) {
              actions = [];
              failureMessage = `La partie « ${step.title} » est incomplète ou invalide après une nouvelle tentative.`;
            }
          } else {
            const dependency = step.dependsOn
              ? steps.find((candidate) => candidate.id === step?.dependsOn)
              : undefined;
            const notions = dependency
              ? listNotionsFromStructureActions(dependency.actions)
              : step.notionPaths || [];
            if (!notions.length) {
              failureMessage = 'Aucune notion valide n’est disponible pour générer les exercices.';
            } else {
              const exercisePrompt = buildExercisePassPrompt(
                execution.prompt,
                detectAgentIntent(execution.prompt).exerciseTypes,
                notions,
              );
              const firstResult = await runAgentGeneration(
                [{ role: 'user', content: exercisePrompt }],
                agentContext,
                { toolChoice: { type: 'tool', toolName: 'create_exercise' }, maxSteps: 6 },
              );
              actions = extractActionsFromResult(firstResult)
                .filter((action) => action.type === 'create_exercise');
              if (!actions.length) {
                failureMessage = 'Aucun exercice n’a été généré pour cette étape.';
              } else if (!hasValidExerciseActions(actions)) {
                const retryResult = await runAgentGeneration(
                  [
                    { role: 'user', content: exercisePrompt },
                    ...(firstResult.text ? [{ role: 'assistant' as const, content: firstResult.text }] : []),
                    { role: 'user', content: 'Corrige les exercices : titres, chemins de notion exacts et paramètres valides, avec au moins une réponse correcte.' },
                  ],
                  agentContext,
                  { toolChoice: { type: 'tool', toolName: 'create_exercise' }, maxSteps: 6 },
                );
                actions = extractActionsFromResult(retryResult)
                  .filter((action) => action.type === 'create_exercise');
                if (!actions.length || !hasValidExerciseActions(actions)) {
                  actions = [];
                  failureMessage = 'Les exercices générés sont incomplets ou invalides après une nouvelle tentative.';
                }
              }
            }
          }
        } catch (error) {
          actions = [];
          failureMessage = stepFailureMessage(error);
        }

        step = {
          ...step,
          status: failureMessage ? 'failed' : 'done',
          actions,
          error: failureMessage,
        };
        steps[stepIndex] = step;
      }

      const failedStep = steps.find((candidate) => candidate.status === 'failed');
      const allDone = steps.every((candidate) => candidate.status === 'done');
      const nextStepIndex = steps.findIndex((candidate) => candidate.status !== 'done');
      const nextStatus = allDone ? 'completed' : failedStep ? 'failed' : 'running';
      const updated = await prisma.agentExecution.update({
        where: { id: body.executionId },
        data: {
          steps: steps as unknown as Prisma.InputJsonValue,
          currentStep: nextStepIndex >= 0 ? nextStepIndex : steps.length,
          status: nextStatus,
          error: failedStep?.error ?? null,
          completedAt: FINAL_STATUS.some((status) => status === nextStatus) ? new Date() : null,
        },
      });
      return Response.json({ step: step ?? null, execution: updated, actions: step?.actions ?? [] });
    }

    if (body.operation === 'createExecution' || body.operation === 'checkpoint') {
      const ownerId = await getAuthenticatedUserId(req);
      if (!ownerId) {
        return Response.json({ error: 'Authentification requise' }, { status: 401 });
      }

      if (body.operation === 'createExecution') {
        const projectId = body.projectId;
        if (!projectId) {
          return Response.json({ error: 'projectId requis' }, { status: 400 });
        }
        if (!isObjectId(projectId)) {
          return Response.json({ error: 'projectId invalide' }, { status: 400 });
        }
        if (typeof body.prompt !== 'string' || body.prompt.length > 2000) {
          return Response.json({ error: 'prompt invalide' }, { status: 400 });
        }
        if (body.steps !== undefined && !Array.isArray(body.steps)) {
          return Response.json({ error: 'steps invalide' }, { status: 400 });
        }

        const project = await assertProjectWriteAccess(ownerId, undefined, projectId);
        if (!project) {
          return Response.json({ error: 'Accès refusé au projet' }, { status: 403 });
        }

        const execution = await prisma.agentExecution.create({
          data: {
            projectName: project.pr_name,
            ownerId,
            prompt: body.prompt,
            status: 'planning',
            currentStep: 0,
            steps: body.steps ?? [],
          },
        });
        return Response.json({ execution });
      }

      if (!body.executionId) {
        return Response.json({ error: 'executionId requis' }, { status: 400 });
      }
      if (!isObjectId(body.executionId)) {
        return Response.json({ error: 'executionId invalide' }, { status: 400 });
      }

      const execution = await prisma.agentExecution.findUnique({
        where: { id: body.executionId },
      });
      if (!execution) {
        return Response.json({ error: 'Exécution introuvable' }, { status: 404 });
      }
      if (execution.ownerId !== ownerId) {
        return Response.json({ error: 'Accès refusé' }, { status: 403 });
      }
      const project = await assertProjectWriteAccess(ownerId, execution.projectName);
      if (!project) {
        return Response.json({ error: 'Accès refusé au projet' }, { status: 403 });
      }

      if (!Array.isArray(execution.steps)) {
        return Response.json({ error: 'steps invalide' }, { status: 400 });
      }
      const steps = execution.steps;
      const stepRecords = steps.filter((step): step is Record<string, unknown> => (
        typeof step === 'object' && step !== null && !Array.isArray(step)
      ));
      const failedStep = stepRecords.find((step) => step.status === 'failed' || step.status === 'error');
      const allDone = steps.length > 0 && stepRecords.length === steps.length
        && stepRecords.every((step) => step.status === 'done');
      const status = failedStep ? 'failed' : allDone ? 'completed' : 'running';
      const currentStep = stepRecords.findIndex((step) => step.status !== 'done');
      const result = stepRecords.flatMap((step) => (
        Array.isArray(step.actions) ? step.actions : []
      ));

      const updated = await prisma.agentExecution.update({
        where: { id: body.executionId },
        data: {
          status,
          currentStep: currentStep < 0 ? steps.length : currentStep,
          steps,
          result,
          error: typeof failedStep?.error === 'string' ? failedStep.error : null,
          completedAt: FINAL_STATUS.includes(status)
            ? execution.completedAt ?? new Date()
            : null,
        },
      });
      return Response.json({ execution: updated });
    }

    if (body.operation === 'resume') {
      const userId = await getAuthenticatedUserId(req);
      if (!userId) {
        return Response.json({ error: 'Authentification requise' }, { status: 401 });
      }
      if (!body.executionId) {
        return Response.json({ error: 'executionId requis' }, { status: 400 });
      }
      if (!isObjectId(body.executionId)) {
        return Response.json({ error: 'executionId invalide' }, { status: 400 });
      }
      const execution = await prisma.agentExecution.findUnique({
        where: { id: body.executionId },
      });
      if (!execution) {
        return Response.json({ error: 'Exécution introuvable' }, { status: 404 });
      }
      if (execution.ownerId !== userId) {
        return Response.json({ error: 'Accès refusé' }, { status: 403 });
      }
      return Response.json({ execution });
    }

    if (body.operation !== undefined) {
      return Response.json({ error: 'Opération invalide' }, { status: 400 });
    }

    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      return Response.json({ error: 'Authentification requise' }, { status: 401 });
    }

    if (context !== undefined && (typeof context !== 'object' || context === null || Array.isArray(context))) {
      return Response.json({ error: 'context invalide' }, { status: 400 });
    }
    if (messages !== undefined && !Array.isArray(messages)) {
      return Response.json({ error: 'messages invalide' }, { status: 400 });
    }

    const agentContext = (context ?? {}) as Record<string, unknown>;
    const rawProjectId = body.projectId ?? agentContext.projectId;
    const rawProjectName = typeof body.projectName === 'string'
      ? body.projectName
      : typeof agentContext.projectName === 'string'
        ? agentContext.projectName
        : '';
    const projectName = rawProjectName.trim();

    if (rawProjectId !== undefined && rawProjectId !== null && !isObjectId(rawProjectId)) {
      return Response.json({ error: 'projectId invalide' }, { status: 400 });
    }
    const projectId = isObjectId(rawProjectId) ? rawProjectId : undefined;
    if (!projectId && !projectName) {
      return Response.json({ error: 'projectId ou projectName requis' }, { status: 400 });
    }

    const project = await assertProjectWriteAccess(
      userId,
      projectName || undefined,
      projectId,
    );
    if (!project) {
      return Response.json({ error: 'Accès refusé au projet' }, { status: 403 });
    }

    if (!isAiConfigured()) {
      return Response.json({ error: 'Configuration IA indisponible' }, { status: 503 });
    }

    const coreMessages = ((messages || []) as Array<{ role?: string; content?: string }>).map((msg) => ({
      role: (msg?.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
      content: typeof msg?.content === 'string' ? msg.content : '',
    }));

    const lastMessageUser = coreMessages.filter((m) => m.role === 'user').pop()?.content || '';
    const lastUser = typeof body.userText === 'string' ? body.userText : lastMessageUser;
    const intent = detectAgentIntent(lastUser);

    const generationContext = { ...agentContext, projectName: project.pr_name };
    let actions: Array<{ type: string; data: unknown; status: string }> = [];
    let resultText = '';

    // ── Passage 1 : cours (si demandé) ──────────────────────────────────────
    if (intent.wantsCourse) {
      let result = await runAgentGeneration(coreMessages, generationContext, {
        toolChoice: { type: 'tool', toolName: 'create_structure' },
        maxSteps: 2,
        timeoutMs: remainingBudgetMs(startedAt),
      });
      actions = extractActionsFromResult(result);
      resultText = result.text || '';

      const needsRetry = !hasValidStructureActions(actions)
        || !hasRichStructureContent(actions);

      if (needsRetry && remainingBudgetMs(startedAt) >= RETRY_MIN_REMAINING_MS) {
        console.warn('[Agent] Structure incomplète — retry avec contenus obligatoires');
        result = await runAgentGeneration(
          [
            ...coreMessages,
            ...(result.text ? [{ role: 'assistant' as const, content: result.text }] : []),
            {
              role: 'user' as const,
              content: `create_structure OBLIGATOIRE pour : "${lastUser}". `
                + 'Chaque partie, chapitre ET paragraphe DOIT avoir un champ intro (HTML, 2-3 phrases). '
                + 'Chaque notion DOIT avoir un champ content (HTML, minimum 80 mots). '
                + 'Ne laisse AUCUN champ intro ou content vide.',
            },
          ],
          generationContext,
          {
            toolChoice: { type: 'tool', toolName: 'create_structure' },
            maxSteps: 2,
            timeoutMs: remainingBudgetMs(startedAt),
          }
        );
        actions = extractActionsFromResult(result);
        resultText = result.text || resultText;
      }
    }

    // ── Passage 2 : exercices (seuls ou après le cours) ─────────────────────
    const needExercisePass = intent.wantsExercises
      && (!intent.wantsCourse || !hasExerciseActions(actions))
      && remainingBudgetMs(startedAt) >= EXERCISE_PASS_MIN_MS;

    if (needExercisePass) {
      console.log('[Agent] Passage génération d\'exercices', {
        types: intent.exerciseTypes,
        withCourse: intent.wantsCourse,
      });

      let notions = listNotionsFromStructureActions(actions);

      // Exercices seuls : rattacher à la notion du contexte éditeur si dispo
      if (!notions.length && agentContext.notionName) {
        notions = [{
          partTitle: String(agentContext.partTitle || 'Partie'),
          chapterTitle: String(agentContext.chapterTitle || 'Chapitre'),
          paraName: String(agentContext.paraName || 'Paragraphe'),
          notionName: String(agentContext.notionName),
        }];
      }

      const exerciseMessages: Array<{ role: 'user' | 'assistant'; content: string }> = intent.wantsCourse
        ? [
            ...coreMessages,
            ...(resultText ? [{ role: 'assistant' as const, content: resultText }] : []),
            {
              role: 'user',
              content: buildExercisePassPrompt(lastUser, intent.exerciseTypes, notions),
            },
          ]
        : [
            ...coreMessages,
            {
              role: 'user',
              content: buildExercisePassPrompt(lastUser, intent.exerciseTypes, notions),
            },
          ];

      try {
        let exerciseResult = await runAgentGeneration(
          exerciseMessages,
          generationContext,
          {
            toolChoice: { type: 'tool', toolName: 'create_exercise' },
            maxSteps: 6,
            timeoutMs: remainingBudgetMs(startedAt),
          }
        );
        let exerciseActions = extractActionsFromResult(exerciseResult);
        if (!hasValidExerciseActions(exerciseActions)
          && remainingBudgetMs(startedAt) >= RETRY_MIN_REMAINING_MS) {
          exerciseResult = await runAgentGeneration(
            [
              ...exerciseMessages,
              {
                role: 'user',
                content: 'Corrige tous les exercices : titre, type, notionPath exact, paramètres valides '
                  + 'et au moins une réponse correcte. N’invente aucun chemin de notion.',
              },
            ],
            generationContext,
            {
              toolChoice: { type: 'tool', toolName: 'create_exercise' },
              maxSteps: 6,
              timeoutMs: remainingBudgetMs(startedAt),
            }
          );
          exerciseActions = extractActionsFromResult(exerciseResult);
        }
        actions = [...actions, ...exerciseActions];
        if (exerciseResult.text) {
          resultText = resultText
            ? `${resultText}\n\n${exerciseResult.text}`
            : exerciseResult.text;
        }
      } catch (exerciseErr) {
        console.error('[Agent] Passage exercices échoué :', exerciseErr);
        // On conserve le cours déjà généré
      }
    }

    const planMatch = resultText.match(/^([\s\S]*?)(?=\n\n|$)/);
    const plan = planMatch?.[1]?.trim() || resultText.slice(0, 500);

    const defaultText = intent.wantsExercises && !intent.wantsCourse
      ? "Génération d'exercices en cours d'exécution…"
      : intent.wantsExercises
        ? "Structure et exercices en cours d'exécution…"
        : "Structure en cours d'exécution…";

    return Response.json({
      text: resultText || (actions.length ? defaultText : plan),
      plan,
      actions,
      agentMode: true,
      intent: {
        wantsCourse: intent.wantsCourse,
        wantsExercises: intent.wantsExercises,
        exerciseTypes: intent.exerciseTypes,
      },
    });
  } catch (error: unknown) {
    console.error('Agent AI Error:', error);
    const isTimeout = error instanceof Error
      && (error.name === 'TimeoutError' || error.name === 'AbortError' || /timed out|timeout|aborted/i.test(error.message));
    const message = isTimeout
      ? 'La génération a dépassé le délai serveur. Réessayez avec une demande plus courte (ex. « 1 partie sur … »).'
      : (error instanceof Error ? error.message : 'Erreur Agent IA');
    return Response.json({ error: message }, { status: isTimeout ? 504 : 500 });
  }
}
