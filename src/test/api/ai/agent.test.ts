import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockGenerateText = vi.hoisted(() => vi.fn());
const mockVerifyToken = vi.hoisted(() => vi.fn());
const mockPrisma = vi.hoisted(() => ({
  agentExecution: {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  project: {
    findFirst: vi.fn(),
  },
}));

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    generateText: mockGenerateText,
    tool: vi.fn((config) => config),
  };
});
vi.mock('@/lib/ai/provider', () => ({
  getModel: vi.fn(() => 'mistral-mock-model'),
  isAiConfigured: vi.fn(() => Boolean(process.env.MISTRAL_API_KEY)),
}));
vi.mock('@/lib/prisma', () => ({ default: mockPrisma }));
vi.mock('@/lib/auth', () => ({
  extractTokenFromHeader: (header: string | null) =>
    header?.startsWith('Bearer ') ? header.slice(7) : header,
  verifyToken: mockVerifyToken,
}));

import { GET, POST } from '@/app/api/ai/agent/route';
import { detectAgentIntent } from '@/lib/ai/editor-tools';
// Limite de débit : Redis simulé, compteur toujours sous la limite.
vi.mock('@/lib/redis', () => ({
  default: { incrWithTtl: vi.fn(async () => ({ count: 1, ttl: 600 })) },
}));

const authenticatedHeaders = {
  'Content-Type': 'application/json',
  'x-user-id': 'a'.repeat(24),
  Authorization: 'Bearer test-token',
};

function makeRequest(body: object, headers = { 'Content-Type': 'application/json' }) {
  return new Request('http://localhost:3000/api/ai/agent', {
    method: 'POST',
    body: JSON.stringify(body),
    headers,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.MISTRAL_API_KEY;
  mockPrisma.project.findFirst.mockResolvedValue({ pr_name: 'Python' });
});

afterEach(() => {
  delete process.env.MISTRAL_API_KEY;
});

function richPart(overrides: Record<string, unknown> = {}) {
  const intro = '<p>Introduction pédagogique détaillée pour cette section du cours avec contexte et objectifs.</p>';
  const content = '<p>Contenu pédagogique complet avec explications, exemples concrets et points clés pour bien comprendre la notion en profondeur. '
    + 'Cette présentation développe les concepts essentiels, montre leurs liens et aide l’apprenant à les réutiliser dans des situations variées.</p>'
    + '<p>Un second paragraphe apporte des détails supplémentaires, une synthèse des idées importantes et des repères utiles pour poursuivre l’apprentissage.</p>';
  return {
    title: 'Introduction',
    intro,
    chapters: [{
      title: 'Chapitre 1',
      intro,
      paragraphs: [{
        title: 'Para 1',
        intro,
        notions: [{ title: 'Notion 1', content }],
      }],
    }],
    ...overrides,
  };
}

function makeExecution(overrides: Record<string, unknown> = {}) {
  return {
    id: 'b'.repeat(24),
    ownerId: 'a'.repeat(24),
    projectName: 'Python',
    prompt: 'Construis un cours sur Python',
    status: 'running',
    currentStep: 0,
    steps: [],
    ...overrides,
  };
}

function structureResult(part: ReturnType<typeof richPart>) {
  return {
    text: '',
    toolCalls: [],
    steps: [{ toolCalls: [{ toolName: 'create_structure', input: { parts: [part] } }] }],
  };
}

function exerciseResult() {
  return {
    text: '',
    toolCalls: [],
    steps: [{
      toolCalls: [{
        toolName: 'create_exercise',
        input: {
          type: 'QCM',
          title: 'Question Python',
          notionPath: {
            partTitle: 'Introduction',
            chapterTitle: 'Chapitre 1',
            paraName: 'Para 1',
            notionName: 'Notion 1',
          },
          parameters: {
            question: 'Quelle réponse est correcte ?',
            options: [
              { id: 'a', text: 'Bonne réponse', isCorrect: true },
              { id: 'b', text: 'Mauvaise réponse', isCorrect: false },
            ],
          },
        },
      }],
    }],
  };
}

function makeStep(
  id: string,
  type: 'structure' | 'exercise',
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    type,
    title: type === 'structure' ? 'Introduction' : 'Exercices pour Introduction',
    status: 'pending',
    actions: [],
    error: null,
    ...(type === 'exercise' ? { notionPaths: [{
      partTitle: 'Introduction',
      chapterTitle: 'Chapitre 1',
      paraName: 'Para 1',
      notionName: 'Notion 1',
    }] } : {}),
    ...overrides,
  };
}

describe('POST /api/ai/agent', () => {
  it('planifie sans écrire dans le cours et enregistre des étapes pending', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(makeExecution({ status: 'planning' }));
    process.env.MISTRAL_API_KEY = 'test-key';
    mockGenerateText.mockResolvedValue(structureResult(richPart()));

    const res = await POST(makeRequest({
      operation: 'plan',
      executionId: 'b'.repeat(24),
      userText: 'Construis un cours sur Python',
      context: {},
    }, authenticatedHeaders));
    const data = await res.json();
    const updateData = mockPrisma.agentExecution.update.mock.calls[0][0].data;

    expect(res.status).toBe(200);
    expect(data.plan).toHaveLength(1);
    expect(data.plan[0]).toMatchObject({ type: 'structure', status: 'pending', actions: [], error: null });
    expect(updateData.status).toBe('planning');
    expect(updateData.steps[0].status).toBe('pending');
    expect(updateData.steps[0].actions).toEqual([]);
    expect(mockPrisma.project.findFirst).not.toHaveBeenCalled();
  });

  it('refuse un plan d’exercices sans notion identifiable', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(makeExecution({ status: 'planning' }));

    const res = await POST(makeRequest({
      operation: 'plan',
      executionId: 'b'.repeat(24),
      userText: 'Génère 3 QCM',
      context: {},
    }, authenticatedHeaders));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Choisissez une notion');
    expect(mockPrisma.agentExecution.update).not.toHaveBeenCalled();
  });

  it('approuve un plan en passant de planning à running', async () => {
    const execution = makeExecution({ status: 'planning' });
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(execution);
    mockPrisma.agentExecution.update.mockImplementation(async ({ data }) => ({ ...execution, ...data }));

    const res = await POST(makeRequest({
      operation: 'approvePlan',
      executionId: 'b'.repeat(24),
    }, authenticatedHeaders));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.execution.status).toBe('running');
    expect(mockPrisma.agentExecution.update.mock.calls[0][0].data.status).toBe('running');
  });

  it('refuse runStep avant approvePlan', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(makeExecution({ status: 'planning' }));

    const res = await POST(makeRequest({
      operation: 'runStep',
      executionId: 'b'.repeat(24),
    }, authenticatedHeaders));

    expect(res.status).toBe(409);
    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  it('exécute une seule étape et la sauvegarde avant la réponse', async () => {
    const execution = makeExecution({ steps: [makeStep('structure-1', 'structure')] });
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(execution);
    mockPrisma.agentExecution.update.mockImplementation(async ({ data }) => ({ ...execution, ...data }));
    process.env.MISTRAL_API_KEY = 'test-key';
    mockGenerateText.mockResolvedValue(structureResult(richPart()));

    const res = await POST(makeRequest({ operation: 'runStep', executionId: 'b'.repeat(24) }, authenticatedHeaders));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(mockGenerateText).toHaveBeenCalledTimes(1);
    expect(data.step.status).toBe('done');
    expect(data.actions).toHaveLength(1);
    expect(mockPrisma.project.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ pr_name: 'Python' }),
    }));
    expect(mockPrisma.agentExecution.update).toHaveBeenCalledTimes(1);
    expect(mockPrisma.agentExecution.update.mock.calls[0][0].data.steps[0].actions).toHaveLength(1);
  });

  it('refuse la deuxième étape si les droits projet ont été retirés', async () => {
    const executionBeforeFirstStep = makeExecution({
      steps: [
        makeStep('structure-1', 'structure'),
        makeStep('structure-2', 'structure', { title: 'Suite' }),
      ],
    });
    const executionBeforeSecondStep = makeExecution({
      steps: [
        makeStep('structure-1', 'structure', {
          status: 'done',
          actions: [{ type: 'create_structure', data: { parts: [richPart()] }, status: 'pending' }],
        }),
        makeStep('structure-2', 'structure', { title: 'Suite' }),
      ],
    });
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique
      .mockResolvedValueOnce(executionBeforeFirstStep)
      .mockResolvedValueOnce(executionBeforeSecondStep);
    mockPrisma.agentExecution.update.mockImplementation(async ({ data }) => ({
      ...executionBeforeFirstStep,
      ...data,
    }));
    mockPrisma.project.findFirst
      .mockResolvedValueOnce({ pr_name: 'Python' })
      .mockResolvedValueOnce(null);
    process.env.MISTRAL_API_KEY = 'test-key';
    mockGenerateText.mockResolvedValue(structureResult(richPart()));

    const firstResponse = await POST(makeRequest({
      operation: 'runStep',
      executionId: 'b'.repeat(24),
    }, authenticatedHeaders));
    const secondResponse = await POST(makeRequest({
      operation: 'runStep',
      executionId: 'b'.repeat(24),
    }, authenticatedHeaders));

    expect(firstResponse.status).toBe(200);
    expect(secondResponse.status).toBe(403);
    expect(await secondResponse.json()).toMatchObject({ error: 'Accès refusé au projet' });
    expect(mockPrisma.project.findFirst).toHaveBeenCalledTimes(2);
    expect(mockGenerateText).toHaveBeenCalledTimes(1);
    expect(mockPrisma.agentExecution.update).toHaveBeenCalledTimes(1);
  });

  it('marque uniquement l’étape structure invalide failed après un retry', async () => {
    const invalidPart = richPart({
      title: 'Introduction',
      chapters: [{
        title: 'Chapitre 1',
        intro: '<p>Introduction de chapitre suffisamment longue pour être lisible.</p>',
        paragraphs: [{
          title: 'Para 1',
          intro: '<p>Introduction de paragraphe suffisamment longue.</p>',
          notions: [{ title: 'Notion 1', content: '<p>Trop court.</p>' }],
        }],
      }],
    });
    const execution = makeExecution({ steps: [
      makeStep('structure-1', 'structure'),
      makeStep('structure-2', 'structure', { title: 'Suite' }),
    ] });
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(execution);
    mockPrisma.agentExecution.update.mockImplementation(async ({ data }) => ({ ...execution, ...data }));
    process.env.MISTRAL_API_KEY = 'test-key';
    mockGenerateText
      .mockResolvedValueOnce(structureResult(invalidPart))
      .mockResolvedValueOnce(structureResult(invalidPart));

    const res = await POST(makeRequest({ operation: 'runStep', executionId: 'b'.repeat(24) }, authenticatedHeaders));
    const data = await res.json();
    const savedSteps = mockPrisma.agentExecution.update.mock.calls[0][0].data.steps;

    expect(res.status).toBe(200);
    expect(mockGenerateText).toHaveBeenCalledTimes(2);
    expect(data.step.status).toBe('failed');
    expect(savedSteps[0].status).toBe('failed');
    expect(savedSteps[1].status).toBe('pending');
    expect(savedSteps[1].actions).toEqual([]);
  });

  it('ne génère pas d’exercices tant que la structure dépendante est failed', async () => {
    const execution = makeExecution({ steps: [
      makeStep('structure-1', 'structure', { status: 'failed', error: 'Structure invalide' }),
      makeStep('exercise-1', 'exercise', { dependsOn: 'structure-1' }),
    ] });
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(execution);
    process.env.MISTRAL_API_KEY = 'test-key';
    mockGenerateText
      .mockResolvedValueOnce(structureResult(richPart({ title: 'Introduction' })));

    const res = await POST(makeRequest({ operation: 'runStep', executionId: 'b'.repeat(24) }, authenticatedHeaders));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.step.type).toBe('structure');
    expect(mockGenerateText).toHaveBeenCalledTimes(1);
    expect(mockGenerateText.mock.calls[0][0].toolChoice).toEqual({ type: 'tool', toolName: 'create_structure' });
  });

  it('marque failed sans retry quand l’IA ne renvoie aucun exercice', async () => {
    const execution = makeExecution({ steps: [makeStep('exercise-1', 'exercise')] });
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(execution);
    mockPrisma.agentExecution.update.mockImplementation(async ({ data }) => ({ ...execution, ...data }));
    process.env.MISTRAL_API_KEY = 'test-key';
    mockGenerateText.mockResolvedValue({ text: '', toolCalls: [], steps: [] });

    const res = await POST(makeRequest({ operation: 'runStep', executionId: 'b'.repeat(24) }, authenticatedHeaders));
    const data = await res.json();
    const updateData = mockPrisma.agentExecution.update.mock.calls[0][0].data;

    expect(res.status).toBe(200);
    expect(mockGenerateText).toHaveBeenCalledTimes(1);
    expect(data.step.status).toBe('failed');
    expect(updateData.status).toBe('failed');
    expect(updateData.error).toMatch(/Aucun exercice/);
  });

  it('termine l’exécution après la dernière étape et renseigne completedAt', async () => {
    const structureAction = { type: 'create_structure', data: { parts: [richPart()] }, status: 'pending' };
    const execution = makeExecution({ steps: [
      makeStep('structure-1', 'structure', { status: 'done', actions: [structureAction] }),
      makeStep('exercise-1', 'exercise', { dependsOn: 'structure-1' }),
    ] });
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(execution);
    mockPrisma.agentExecution.update.mockImplementation(async ({ data }) => ({ ...execution, ...data }));
    process.env.MISTRAL_API_KEY = 'test-key';
    mockGenerateText.mockResolvedValue(exerciseResult());

    const res = await POST(makeRequest({ operation: 'runStep', executionId: 'b'.repeat(24) }, authenticatedHeaders));
    const data = await res.json();
    const updateData = mockPrisma.agentExecution.update.mock.calls[0][0].data;

    expect(res.status).toBe(200);
    expect(data.step.status).toBe('done');
    expect(updateData.status).toBe('completed');
    expect(updateData.completedAt).toBeInstanceOf(Date);
  });

  it('reprend à la première étape non done après une interruption', async () => {
    const completedStructure = { type: 'create_structure', data: { parts: [richPart({ title: 'Terminé' })] }, status: 'pending' };
    const execution = makeExecution({ steps: [
      makeStep('structure-1', 'structure', { status: 'done', actions: [completedStructure] }),
      makeStep('exercise-1', 'exercise', { status: 'done', dependsOn: 'structure-1' }),
      makeStep('structure-2', 'structure', { title: 'Suite' }),
      makeStep('exercise-2', 'exercise', { title: 'Exercices pour Suite', dependsOn: 'structure-2' }),
    ] });
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(execution);
    mockPrisma.agentExecution.update.mockImplementation(async ({ data }) => ({ ...execution, ...data }));
    process.env.MISTRAL_API_KEY = 'test-key';
    mockGenerateText.mockResolvedValue(structureResult(richPart({ title: 'Suite' })));

    const res = await POST(makeRequest({ operation: 'runStep', executionId: 'b'.repeat(24) }, authenticatedHeaders));
    const data = await res.json();
    const updateData = mockPrisma.agentExecution.update.mock.calls[0][0].data;

    expect(res.status).toBe(200);
    expect(data.step.id).toBe('structure-2');
    expect(mockGenerateText).toHaveBeenCalledTimes(1);
    expect(updateData.steps[0].status).toBe('done');
    expect(updateData.steps[2].status).toBe('done');
    expect(updateData.currentStep).toBe(3);
  });

  it.each(['runStep', 'cancel'])('refuse %s pour une exécution appartenant à un autre utilisateur', async (operation) => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(makeExecution({ ownerId: 'c'.repeat(24) }));

    const res = await POST(makeRequest({ operation, executionId: 'b'.repeat(24) }, authenticatedHeaders));

    expect(res.status).toBe(403);
    expect(mockPrisma.agentExecution.update).not.toHaveBeenCalled();
  });

  it('rejette executionId abc pour runStep', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });

    const res = await POST(makeRequest({ operation: 'runStep', executionId: 'abc' }, authenticatedHeaders));

    expect(res.status).toBe(400);
    expect(mockPrisma.agentExecution.findUnique).not.toHaveBeenCalled();
  });

  it('annule l’exécution sans supprimer les étapes done', async () => {
    const doneStep = makeStep('structure-1', 'structure', { status: 'done' });
    const execution = makeExecution({ steps: [doneStep], currentStep: 1 });
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(execution);
    mockPrisma.agentExecution.update.mockImplementation(async ({ data }) => ({ ...execution, ...data }));

    const res = await POST(makeRequest({ operation: 'cancel', executionId: 'b'.repeat(24) }, authenticatedHeaders));
    const data = await res.json();
    const updateData = mockPrisma.agentExecution.update.mock.calls[0][0].data;

    expect(res.status).toBe(200);
    expect(updateData.status).toBe('cancelled');
    expect(updateData.completedAt).toBeInstanceOf(Date);
    expect(updateData).not.toHaveProperty('steps');
    expect(data.execution.steps).toEqual([doneStep]);
  });

  it('refuse la branche directe sans authentification', async () => {
    process.env.MISTRAL_API_KEY = 'test-key';

    const res = await POST(makeRequest({
      messages: [{ role: 'user', content: 'Construis un cours sur Python' }],
      context: { projectName: 'Python' },
    }));

    expect(res.status).toBe(401);
    expect(mockPrisma.project.findFirst).not.toHaveBeenCalled();
    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  it('refuse la branche directe sans projet ciblé', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    process.env.MISTRAL_API_KEY = 'test-key';

    const res = await POST(makeRequest({
      messages: [{ role: 'user', content: 'Construis un cours sur Python' }],
      context: {},
    }, authenticatedHeaders));

    expect(res.status).toBe(400);
    expect(mockPrisma.project.findFirst).not.toHaveBeenCalled();
    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  it('refuse la branche directe si l’utilisateur n’a pas les droits en écriture sur le projet', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.project.findFirst.mockResolvedValue(null);
    process.env.MISTRAL_API_KEY = 'test-key';

    const res = await POST(makeRequest({
      messages: [{ role: 'user', content: 'Construis un cours sur Python' }],
      context: { projectName: 'Python' },
    }, authenticatedHeaders));

    expect(res.status).toBe(403);
    expect(mockPrisma.project.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        pr_name: 'Python',
        OR: expect.arrayContaining([
          { owner_id: 'a'.repeat(24) },
          {
            invitations: {
              some: {
                guest_id: 'a'.repeat(24),
                invitation_state: 'Accepted',
                role: 'EDITOR',
              },
            },
          },
        ]),
      }),
    }));
    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  it('rejette une opération inconnue avant la génération directe', async () => {
    const res = await POST(makeRequest({
      operation: 'unknownOp',
      messages: [{ role: 'user', content: 'Construis un cours' }],
      context: { projectName: 'Python' },
    }, authenticatedHeaders));

    expect(res.status).toBe(400);
    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  it('priorise userText pour détecter l’intention malgré le cadrage dans context', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.project.findFirst.mockResolvedValue({ pr_name: 'Python' });
    process.env.MISTRAL_API_KEY = 'test-key';
    mockGenerateText.mockResolvedValue({ text: '', toolCalls: [], steps: [] });

    const res = await POST(makeRequest({
      userText: 'Génère 3 QCM',
      messages: [{ role: 'user', content: 'Génère 3 QCM\nObjectif : comprendre la notion de pile' }],
      context: { projectName: 'Python', objectives: 'comprendre la notion de pile' },
    }, authenticatedHeaders));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.intent).toMatchObject({ wantsCourse: false, wantsExercises: true });
  });

  it('retourne 503 si le fournisseur IA n’est pas configuré', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.project.findFirst.mockResolvedValue({ pr_name: 'Python' });

    const res = await POST(makeRequest({
      messages: [{ role: 'user', content: 'Construis un cours' }],
      context: { projectName: 'Python' },
    }, authenticatedHeaders));
    const data = await res.json();

    expect(res.status).toBe(503);
    expect(data.error).toMatch(/Configuration IA indisponible/);
  });

  it('retourne plan, actions et agentMode', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.project.findFirst.mockResolvedValue({ pr_name: 'Python' });
    process.env.MISTRAL_API_KEY = 'test-key';
    mockGenerateText.mockResolvedValue({
      text: 'Plan:\n1. Partie intro',
      toolCalls: [],
      steps: [{
        toolCalls: [
          {
            toolName: 'create_structure',
            input: {
              parts: [richPart()],
            },
          },
        ],
      }],
    });

    const res = await POST(makeRequest({
      messages: [{ role: 'user', content: 'Construis un cours sur Python' }],
      context: { projectName: 'Python' },
    }, authenticatedHeaders));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.agentMode).toBe(true);
    expect(data.plan).toBeTruthy();
    expect(data.actions).toHaveLength(1);
    expect(data.actions[0].type).toBe('create_structure');
    expect(data.actions[0].data.parts).toHaveLength(1);
  });

  it('retry si première réponse sans structure valide', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.project.findFirst.mockResolvedValue({ pr_name: 'Quantique' });
    process.env.MISTRAL_API_KEY = 'test-key';
    mockGenerateText
      .mockResolvedValueOnce({
        text: 'Plan seulement sans outil',
        toolCalls: [{ toolName: 'create_structure', input: { parts: [] } }],
        steps: [],
      })
      .mockResolvedValueOnce({
        text: '',
        toolCalls: [],
        steps: [{
          toolCalls: [{
            toolName: 'create_structure',
            input: {
              parts: [richPart({
                title: 'Partie A',
                chapters: [{
                  title: 'Ch 1',
                  intro: '<p>Intro chapitre avec objectifs pédagogiques clairs pour guider l apprenant.</p>',
                  paragraphs: [{
                    title: 'P1',
                    intro: '<p>Intro paragraphe avec contexte et annonce du contenu à venir.</p>',
                    notions: [{
                      title: 'N1',
                      content: '<p>Contenu notion détaillé avec explications, exemples concrets et points essentiels à mémoriser pour la suite.</p>',
                    }],
                  }],
                }],
              })],
            },
          }],
        }],
      });

    const res = await POST(makeRequest({
      messages: [{ role: 'user', content: 'Cours quantique' }],
      context: { projectName: 'Quantique' },
    }, authenticatedHeaders));
    const data = await res.json();

    expect(mockGenerateText).toHaveBeenCalledTimes(2);
    expect(data.actions[0].data.parts[0].title).toBe('Partie A');
  });

  it('refuse la création de suivi si l’utilisateur n’a pas accès au projet', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.project.findFirst.mockResolvedValue(null);

    const res = await POST(makeRequest({
      operation: 'createExecution',
      projectId: 'b'.repeat(24),
      prompt: 'Créer un cours',
    }, authenticatedHeaders));

    expect(res.status).toBe(403);
    expect(mockPrisma.agentExecution.create).not.toHaveBeenCalled();
  });

  it('crée le suivi après vérification de l’accès au projet', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.project.findFirst.mockResolvedValue({ pr_name: 'Cours Python' });
    mockPrisma.agentExecution.create.mockResolvedValue({ id: 'b'.repeat(24) });

    const res = await POST(makeRequest({
      operation: 'createExecution',
      projectId: 'c'.repeat(24),
      projectName: 'nom falsifié',
      prompt: 'Créer un cours',
    }, authenticatedHeaders));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(mockPrisma.project.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        pr_id: 'c'.repeat(24),
        OR: expect.arrayContaining([
          { owner_id: 'a'.repeat(24) },
          {
            invitations: {
              some: {
                guest_id: 'a'.repeat(24),
                invitation_state: 'Accepted',
                role: 'EDITOR',
              },
            },
          },
        ]),
      }),
    }));
    expect(mockPrisma.agentExecution.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        projectName: 'Cours Python',
        ownerId: 'a'.repeat(24),
      }),
    });
    expect(data.execution.id).toBe('b'.repeat(24));
  });

  it('refuse un identifiant de projet invalide avant Prisma', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });

    const res = await POST(makeRequest({
      operation: 'createExecution',
      projectId: 'not-an-object-id',
      prompt: 'Créer un cours',
    }, authenticatedHeaders));

    expect(res.status).toBe(400);
    expect(mockPrisma.project.findFirst).not.toHaveBeenCalled();
  });

  it('vérifie le propriétaire lors de la reprise', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue({
      id: 'b'.repeat(24),
      ownerId: 'c'.repeat(24),
    });

    const res = await POST(makeRequest({
      operation: 'resume',
      executionId: 'b'.repeat(24),
    }, authenticatedHeaders));

    expect(res.status).toBe(403);
  });

  it('refuse un checkpoint si le projet ne permet plus l’écriture', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(makeExecution());
    mockPrisma.project.findFirst.mockResolvedValue(null);

    const res = await POST(makeRequest({
      operation: 'checkpoint',
      executionId: 'b'.repeat(24),
    }, authenticatedHeaders));

    expect(res.status).toBe(403);
    expect(mockPrisma.agentExecution.update).not.toHaveBeenCalled();
  });

  it('refuse un checkpoint si l’utilisateur n’est pas propriétaire', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(makeExecution({ ownerId: 'c'.repeat(24) }));

    const res = await POST(makeRequest({
      operation: 'checkpoint',
      executionId: 'b'.repeat(24),
    }, authenticatedHeaders));

    expect(res.status).toBe(403);
    expect(mockPrisma.project.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.agentExecution.update).not.toHaveBeenCalled();
  });

  it('recalcule le checkpoint depuis les étapes stockées et ignore les champs falsifiés', async () => {
    const storedSteps = [
      { label: 'Analyse', status: 'done', actions: [{ type: 'create_structure', data: { stored: true } }] },
      { label: 'Insertion', status: 'running', actions: [] },
    ];
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(makeExecution({
      steps: storedSteps,
      result: { storedResult: true },
    }));

    const res = await POST(makeRequest({
      operation: 'checkpoint',
      executionId: 'b'.repeat(24),
      status: 'completed',
      currentStep: 999,
      steps: [{ label: 'Forged', status: 'done' }],
      result: { forged: true },
      error: 'forged',
    }, authenticatedHeaders));
    const updateData = mockPrisma.agentExecution.update.mock.calls[0][0].data;

    expect(res.status).toBe(200);
    expect(updateData).toMatchObject({
      status: 'running',
      currentStep: 1,
      steps: storedSteps,
      result: storedSteps[0].actions,
      error: null,
      completedAt: null,
    });
    expect(updateData.steps).not.toEqual([{ label: 'Forged', status: 'done' }]);
    expect(updateData.result).not.toEqual({ forged: true });
  });

  it('crée un checkpoint nominal depuis un état terminé stocké', async () => {
    const storedActions = [{ type: 'create_exercise', data: { stored: true } }];
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(makeExecution({
      steps: [{ label: 'Exécution', status: 'done', actions: storedActions }],
    }));

    const res = await POST(makeRequest({
      operation: 'checkpoint',
      executionId: 'b'.repeat(24),
    }, authenticatedHeaders));
    const updateData = mockPrisma.agentExecution.update.mock.calls[0][0].data;

    expect(res.status).toBe(200);
    expect(mockPrisma.project.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ pr_name: 'Python' }),
    }));
    expect(updateData).toMatchObject({
      status: 'completed',
      currentStep: 1,
      result: storedActions,
      error: null,
    });
    expect(updateData.completedAt).toBeInstanceOf(Date);
  });

  it('rejette steps fourni si sa valeur n’est pas un tableau lors de la création', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });

    const res = await POST(makeRequest({
      operation: 'createExecution',
      projectId: 'b'.repeat(24),
      prompt: 'Cours',
      steps: {},
    }, authenticatedHeaders));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('steps invalide');
  });

  it('ignore currentStep fourni et le recalcule depuis les étapes stockées', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue(makeExecution({
      steps: [{ label: 'Analyse', status: 'pending', actions: [] }],
    }));

    const res = await POST(makeRequest({
      operation: 'checkpoint',
      executionId: 'b'.repeat(24),
      status: 'running',
      currentStep: 99,
    }, authenticatedHeaders));

    expect(res.status).toBe(200);
    expect(mockPrisma.agentExecution.update.mock.calls[0][0].data.currentStep).toBe(0);
  });

  it('rejette un prompt qui dépasse 2000 caractères', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });

    const res = await POST(makeRequest({
      operation: 'createExecution',
      projectId: 'b'.repeat(24),
      prompt: 'x'.repeat(2001),
    }, authenticatedHeaders));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('prompt invalide');
  });

  it('retourne 400 pour un JSON invalide', async () => {
    const res = await POST(new Request('http://localhost:3000/api/ai/agent', {
      method: 'POST',
      body: '{invalid json',
      headers: authenticatedHeaders,
    }));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Corps de requête invalide');
  });
});

describe('detectAgentIntent', () => {
  it('détecte les exercices seuls sans interpréter les termes de cadrage comme un cours', () => {
    expect(detectAgentIntent('Génère 3 QCM')).toMatchObject({
      wantsCourse: false,
      wantsExercises: true,
    });
    expect(detectAgentIntent('comprendre la notion de pile, niveau débutant')).toMatchObject({
      wantsCourse: false,
      wantsExercises: false,
    });
  });

  it('détecte un cours explicite et une demande combinée', () => {
    expect(detectAgentIntent('Construis un cours sur Python').wantsCourse).toBe(true);
    expect(detectAgentIntent('un cours avec 3 QCM')).toMatchObject({
      wantsCourse: true,
      wantsExercises: true,
    });
  });
});

describe('GET /api/ai/agent', () => {
  it('retourne 401 sans token', async () => {
    const res = await GET(new Request(
      `http://localhost:3000/api/ai/agent?executionId=${'b'.repeat(24)}`,
    ));

    expect(res.status).toBe(401);
  });

  it('refuse l’accès au suivi d’un autre utilisateur', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue({
      id: 'b'.repeat(24),
      ownerId: 'c'.repeat(24),
    });

    const res = await GET(new Request(
      `http://localhost:3000/api/ai/agent?executionId=${'b'.repeat(24)}`,
      { headers: authenticatedHeaders },
    ));

    expect(res.status).toBe(403);
  });

  it('rejette un identifiant invalide avant Prisma', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });

    const res = await GET(new Request(
      'http://localhost:3000/api/ai/agent?executionId=abc',
      { headers: authenticatedHeaders },
    ));

    expect(res.status).toBe(400);
    expect(mockPrisma.agentExecution.findUnique).not.toHaveBeenCalled();
  });
});
