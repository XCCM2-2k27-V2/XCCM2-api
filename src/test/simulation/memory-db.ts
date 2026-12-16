/**
 * Base de données en mémoire pour simuler le parcours étudiant (P6) sans MongoDB.
 *
 * Elle répond aux appels Prisma utilisés par les routes testées (findUnique, findFirst,
 * findMany, count, create, update) avec les filtres qu'elles emploient (égalité, null,
 * in, not, OR, AND, clés composées) et suit les relations déclarées ci-dessous pour
 * `select` et `include`. Les routes s'exécutent donc telles quelles, sur des données réelles.
 */

type Row = Record<string, any>;

/** Clé primaire de chaque modèle. */
const PRIMARY_KEY: Record<string, string> = {
    user: "user_id", project: "pr_id", part: "part_id", chapter: "chapter_id",
    paragraph: "para_id", notion: "notion_id", classroom: "id", enrollment: "id",
    classroomProject: "id", exercise: "id", submission: "id", notification: "id",
    learningActivity: "id", submissionReview: "id",
};

/** Relations suivies par select / include : [modèle cible, champ local, champ cible, liste ?] */
const RELATIONS: Record<string, Record<string, [string, string, string, boolean]>> = {
    submission: { exercise: ["exercise", "exercise_id", "id", false], student: ["user", "student_id", "user_id", false] },
    classroomProject: { project: ["project", "project_id", "pr_id", false], classroom: ["classroom", "classroom_id", "id", false] },
    classroom: { enrollments: ["enrollment", "id", "classroom_id", true] },
    notion: { paragraph: ["paragraph", "parent_para", "para_id", false] },
    enrollment: { classroom: ["classroom", "classroom_id", "id", false] },
    project: { parts: ["part", "pr_id", "parent_pr", true] },
    part: { chapters: ["chapter", "part_id", "parent_part", true] },
    chapter: { paragraphs: ["paragraph", "chapter_id", "parent_chapter", true], part: ["part", "parent_part", "part_id", false] },
    paragraph: { notions: ["notion", "para_id", "parent_para", true], chapter: ["chapter", "parent_chapter", "chapter_id", false] },
};

/** Valeurs par défaut du schéma appliquées à la création. */
const DEFAULTS: Record<string, () => Row> = {
    submission: () => ({ submitted_at: new Date(), status: null }),
    submissionReview: () => ({ created_at: new Date(), grade_history: [], ai_score: null, ai_feedback: null, reviewed_by: null, reviewed_at: null }),
    notification: () => ({ created_at: new Date(), is_read: false }),
    exercise: () => ({ order: 0, settings: {}, project_id: null, part_id: null, chapter_id: null, para_id: null, notion_id: null }),
    learningActivity: () => ({ started_at: new Date(), last_seen: new Date(), duration_s: 0 }),
    enrollment: () => ({ enrolled_at: new Date() }),
};

let counter = 0;
export const newId = () => (++counter).toString(16).padStart(24, "a");

function matchValue(value: any, cond: any): boolean {
    if (cond === null) return value === null || value === undefined;
    if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
    if (typeof cond === "object" && !Array.isArray(cond)) {
        if ("in" in cond) return cond.in.includes(value);
        if ("not" in cond) return !matchValue(value, cond.not);
        if ("gt" in cond) return value > cond.gt;
        if ("equals" in cond) return matchValue(value, cond.equals);
    }
    return value === cond;
}

/** Base courante, pour suivre les relations dans les filtres (classroom: { enrollments: { some } }). */
let currentDb: MemoryDb | null = null;
const bindDb = (db: MemoryDb) => { currentDb = db; };

function matchRelation(model: string, row: Row, key: string, cond: Row): boolean {
    const [target, localKey, targetKey, many] = RELATIONS[model][key];
    const related = currentDb!.table(target).filter((r) => r[targetKey] === row[localKey]);
    if (!many) return related.length > 0 && matches(related[0], cond, target);
    if ("some" in cond) return related.some((r) => matches(r, cond.some, target));
    if ("every" in cond) return related.every((r) => matches(r, cond.every, target));
    if ("none" in cond) return !related.some((r) => matches(r, cond.none, target));
    return false;
}

function matches(row: Row, where: Row | undefined, model?: string): boolean {
    if (where && model) {
        for (const [key, cond] of Object.entries(where)) {
            if (RELATIONS[model]?.[key] && cond && typeof cond === "object" && !(key in row)) {
                if (!matchRelation(model, row, key, cond as Row)) return false;
            }
        }
        where = Object.fromEntries(Object.entries(where).filter(([key]) => !(RELATIONS[model]?.[key] && !(key in row))));
    }
    if (!where) return true;
    return Object.entries(where).every(([key, cond]) => {
        if (key === "OR") return (cond as Row[]).some((w) => matches(row, w));
        if (key === "AND") return (cond as Row[]).every((w) => matches(row, w));
        // clé composée Prisma : student_id_classroom_id: { student_id, classroom_id }
        if (cond && typeof cond === "object" && !(cond instanceof Date) && !("in" in cond) && !("not" in cond) && !("equals" in cond) && !("gt" in cond) && !(key in row)) {
            return matches(row, cond);
        }
        return matchValue(row[key], cond);
    });
}

export class MemoryDb {
    tables: Record<string, Row[]> = {};

    table(model: string): Row[] {
        return (this.tables[model] ??= []);
    }

    insert(model: string, data: Row): Row {
        const pk = PRIMARY_KEY[model];
        const row = { ...(DEFAULTS[model]?.() ?? {}), ...data };
        if (!row[pk]) row[pk] = newId();
        this.table(model).push(row);
        return row;
    }

    /** Applique select / include à une ligne, en suivant les relations. */
    private shape(model: string, row: Row, args: Row = {}): Row {
        const relations = RELATIONS[model] ?? {};
        const resolve = (name: string, sub: any) => {
            const [target, localKey, targetKey, many] = relations[name];
            const found = this.table(target).filter((r) => r[targetKey] === row[localKey]);
            const nested = sub === true ? {} : sub;
            if (many) {
                const list = found.filter((r) => matches(r, nested.where, target));
                return list.map((r) => this.shape(target, r, nested));
            }
            return found[0] ? this.shape(target, found[0], nested) : null;
        };
        if (args.select) {
            const out: Row = {};
            for (const [key, sub] of Object.entries(args.select)) {
                if (!sub) continue;
                out[key] = relations[key] ? resolve(key, sub) : row[key];
            }
            return out;
        }
        const out: Row = { ...row };
        for (const [key, sub] of Object.entries(args.include ?? {})) {
            if (sub && relations[key]) out[key] = resolve(key, sub);
        }
        return out;
    }

    private sort(rows: Row[], orderBy: any): Row[] {
        if (!orderBy) return rows;
        const [[key, dir]] = Object.entries(Array.isArray(orderBy) ? orderBy[0] : orderBy) as [string, string][];
        return [...rows].sort((a, b) => {
            const av = a[key] instanceof Date ? a[key].getTime() : a[key];
            const bv = b[key] instanceof Date ? b[key].getTime() : b[key];
            return (av < bv ? -1 : av > bv ? 1 : 0) * (dir === "desc" ? -1 : 1);
        });
    }

    /** Client imitant l'API de Prisma, modèle par modèle. */
    client(): any {
        bindDb(this);
        const model = (name: string) => ({
            findUnique: async (args: Row) => {
                const row = this.table(name).find((r) => matches(r, args.where, name));
                return row ? this.shape(name, row, args) : null;
            },
            findFirst: async (args: Row = {}) => {
                const row = this.sort(this.table(name).filter((r) => matches(r, args.where, name)), args.orderBy)[0];
                return row ? this.shape(name, row, args) : null;
            },
            findMany: async (args: Row = {}) =>
                this.sort(this.table(name).filter((r) => matches(r, args.where, name)), args.orderBy).map((r) => this.shape(name, r, args)),
            count: async (args: Row = {}) => this.table(name).filter((r) => matches(r, args.where, name)).length,
            create: async (args: Row) => this.shape(name, this.insert(name, args.data), args),
            updateMany: async (args: Row) => {
                const rows = this.table(name).filter((r) => matches(r, args.where, name));
                for (const row of rows) Object.assign(row, args.data);
                return { count: rows.length };
            },
            upsert: async (args: Row) => {
                const row = this.table(name).find((r) => matches(r, args.where, name));
                if (!row) return this.shape(name, this.insert(name, args.create), args);
                return model(name).update({ where: args.where, data: args.update, select: args.select, include: args.include });
            },
            update: async (args: Row) => {
                const row = this.table(name).find((r) => matches(r, args.where, name));
                if (!row) throw new Error(`${name} introuvable`);
                for (const [key, value] of Object.entries(args.data)) {
                    if (value && typeof value === "object" && "push" in (value as Row)) {
                        row[key] = [...(row[key] ?? []), (value as Row).push];
                    } else if (value && typeof value === "object" && "set" in (value as Row)) {
                        row[key] = (value as Row).set;
                    } else if (value && typeof value === "object" && "increment" in (value as Row)) {
                        row[key] = (row[key] ?? 0) + (value as Row).increment;
                    } else {
                        row[key] = value;
                    }
                }
                return this.shape(name, row, args);
            },
        });
        const client: any = new Proxy({}, {
            get: (_t, prop: string) => prop === "$transaction"
                // Transaction : interactive (fonction) ou lot d'opérations déjà lancées
                ? async (arg: any) => (typeof arg === "function" ? arg(client) : Promise.all(arg))
                : model(prop),
        });
        return client;
    }
}
