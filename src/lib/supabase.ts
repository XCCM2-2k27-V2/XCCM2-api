/**
 * Client Supabase Storage (publication / uploads cloud — Vercel).
 * Optionnel : si SUPABASE_* absents, object-storage bascule sur MinIO.
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

/**
 * Valeurs d'exemple de .env.example (« https://YOUR_PROJECT.supabase.co »,
 * « your-service-role-key ») : une copie non remplie ne doit pas faire croire que
 * Supabase est configuré, sinon tous les envois partent vers une adresse fictive
 * au lieu de MinIO.
 */
function isPlaceholder(value: string): boolean {
    return /your[_-]?project|your-service-role-key|^changeme/i.test(value);
}

export function isSupabaseConfigured(): boolean {
    const url = process.env.SUPABASE_URL?.trim();
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    return !!(url && key && !isPlaceholder(url) && !isPlaceholder(key));
}

export function getSupabase(): SupabaseClient {
    if (!isSupabaseConfigured()) {
        throw new Error(
            "SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY doivent être définies"
        );
    }
    if (!client) {
        client = createClient(
            process.env.SUPABASE_URL!,
            process.env.SUPABASE_SERVICE_ROLE_KEY!,
            {
                auth: {
                    autoRefreshToken: false,
                    persistSession: false,
                },
            }
        );
    }
    return client;
}

export const SUPABASE_DOCUMENTS_BUCKET =
    process.env.SUPABASE_BUCKET_NAME || "xccm-documents";

export const SUPABASE_UPLOADS_BUCKET =
    process.env.SUPABASE_UPLOADS_BUCKET ||
    process.env.SUPABASE_BUCKET_NAME ||
    "xccm-documents";
