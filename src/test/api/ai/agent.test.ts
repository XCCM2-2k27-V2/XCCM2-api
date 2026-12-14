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
vi.mock('@ai-sdk/mistral', () => ({
  mistral: vi.fn(() => 'mistral-mock-model'),
}));
vi.mock('@/lib/prisma', () => ({ default: mockPrisma }));
vi.mock('@/lib/auth', () => ({
  extractTokenFromHeader: (header: string | null) =>
    header?.startsWith('Bearer ') ? header.slice(7) : null,
  verifyToken: mockVerifyToken,
}));

import { GET, POST } from '@/app/api/ai/agent/route';
import { detectAgentIntent } from '@/lib/ai/editor-tools';

const authenticatedHeaders = {
  'Content-Type': 'application/json',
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
});

afterEach(() => {
  delete process.env.MISTRAL_API_KEY;
});

function richPart(overrides: Record<string, unknown> = {}) {
  const intro = '<p>Introduction pédagogique détaillée pour cette section du cours avec contexte et objectifs.</p>';
  const content = '<p>Contenu pédagogique complet avec explications, exemples et points clés pour bien comprendre la notion en profondeur.</p>'
    + '<p>Deuxième paragraphe avec détails supplémentaires et synthèse des idées importantes à retenir.</p>';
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

describe('POST /api/ai/agent', () => {
  it('priorise userText pour détecter l’intention malgré le cadrage dans context', async () => {
    process.env.MISTRAL_API_KEY = 'test-key';
    mockGenerateText.mockResolvedValue({ text: '', toolCalls: [], steps: [] });

    const res = await POST(makeRequest({
      userText: 'Génère 3 QCM',
      messages: [{ role: 'user', content: 'Génère 3 QCM\nObjectif : comprendre la notion de pile' }],
      context: { objectives: 'comprendre la notion de pile' },
    }));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.intent).toMatchObject({ wantsCourse: false, wantsExercises: true });
  });

  it('retourne 503 si MISTRAL_API_KEY est manquante', async () => {
    const res = await POST(makeRequest({
      messages: [{ role: 'user', content: 'Construis un cours' }],
      context: {},
    }));
    const data = await res.json();

    expect(res.status).toBe(503);
    expect(data.error).toMatch(/MISTRAL_API_KEY/);
  });

  it('retourne plan, actions et agentMode', async () => {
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
    }));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.agentMode).toBe(true);
    expect(data.plan).toBeTruthy();
    expect(data.actions).toHaveLength(1);
    expect(data.actions[0].type).toBe('create_structure');
    expect(data.actions[0].data.parts).toHaveLength(1);
  });

  it('retry si première réponse sans structure valide', async () => {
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
      context: {},
    }));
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

  it('rejette un status de checkpoint invalide', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });

    const res = await POST(makeRequest({
      operation: 'checkpoint',
      executionId: 'b'.repeat(24),
      status: 'done',
    }, authenticatedHeaders));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('status invalide');
  });

  it.each([
    ['completed', true],
    ['running', false],
  ])('completedAt dépend du status %s', async (status, isFinal) => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue({
      id: 'b'.repeat(24),
      ownerId: 'a'.repeat(24),
      currentStep: 0,
      steps: [],
    });

    const res = await POST(makeRequest({
      operation: 'checkpoint',
      executionId: 'b'.repeat(24),
      status,
    }, authenticatedHeaders));

    expect(res.status).toBe(200);
    const completedAt = mockPrisma.agentExecution.update.mock.calls[0][0].data.completedAt;
    if (isFinal) {
      expect(completedAt).toBeInstanceOf(Date);
    } else {
      expect(completedAt).toBeNull();
    }
  });

  it.each([
    { operation: 'createExecution', projectId: 'b'.repeat(24), prompt: 'Cours', steps: {} },
    { operation: 'checkpoint', executionId: 'b'.repeat(24), status: 'running', steps: {} },
  ])('rejette steps lorsque la valeur fournie n’est pas un tableau', async (body) => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });

    const res = await POST(makeRequest(body, authenticatedHeaders));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('steps invalide');
  });

  it('rejette un currentStep hors des limites de steps', async () => {
    mockVerifyToken.mockResolvedValue({ userId: 'a'.repeat(24) });
    mockPrisma.agentExecution.findUnique.mockResolvedValue({
      id: 'b'.repeat(24),
      ownerId: 'a'.repeat(24),
      currentStep: 0,
      steps: [],
    });

    const res = await POST(makeRequest({
      operation: 'checkpoint',
      executionId: 'b'.repeat(24),
      status: 'running',
      currentStep: 1,
    }, authenticatedHeaders));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('currentStep invalide');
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
