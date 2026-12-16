import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { uploadObject } = vi.hoisted(() => ({ uploadObject: vi.fn() }));
vi.mock("@/lib/object-storage", () => ({ uploadObject, UPLOADS_BUCKET: "xccm-uploads" }));

import { saveProfilePicture, UnsupportedImageError } from "@/lib/storage";
import { isSupabaseConfigured } from "@/lib/supabase";

const image = (type: string) => new File([new Uint8Array([1, 2, 3])], "photo.bin", { type });

describe("saveProfilePicture", () => {
    beforeEach(() => {
        uploadObject.mockReset();
        uploadObject.mockImplementation(async (bucket: string, key: string) => ({
            url: `http://localhost:9000/${bucket}/${key}`,
            key,
            size: 3,
        }));
    });

    it("envoie la photo dans le stockage objet et renvoie son adresse publique", async () => {
        const url = await saveProfilePicture(image("image/png"));
        expect(uploadObject).toHaveBeenCalledWith(
            "xccm-uploads",
            expect.stringMatching(/^profile_pictures\/[0-9a-f-]{36}\.png$/),
            expect.any(Buffer),
            "image/png"
        );
        expect(url).toMatch(/^http:\/\/localhost:9000\/xccm-uploads\/profile_pictures\/.+\.png$/);
    });

    it("refuse le SVG et les types inconnus, sans rien envoyer", async () => {
        await expect(saveProfilePicture(image("image/svg+xml"))).rejects.toBeInstanceOf(UnsupportedImageError);
        await expect(saveProfilePicture(image("text/html"))).rejects.toBeInstanceOf(UnsupportedImageError);
        expect(uploadObject).not.toHaveBeenCalled();
    });
});

describe("isSupabaseConfigured", () => {
    const saved = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY };
    afterEach(() => {
        process.env.SUPABASE_URL = saved.url;
        process.env.SUPABASE_SERVICE_ROLE_KEY = saved.key;
        if (saved.url === undefined) delete process.env.SUPABASE_URL;
        if (saved.key === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    });

    it("ignore les valeurs d'exemple : MinIO est alors utilisé", () => {
        process.env.SUPABASE_URL = "https://YOUR_PROJECT.supabase.co";
        process.env.SUPABASE_SERVICE_ROLE_KEY = "your-service-role-key";
        expect(isSupabaseConfigured()).toBe(false);
    });

    it("accepte un vrai projet", () => {
        process.env.SUPABASE_URL = "https://abcdefgh.supabase.co";
        process.env.SUPABASE_SERVICE_ROLE_KEY = "eyJhbGciOiJIUzI1NiJ9.x.y";
        expect(isSupabaseConfigured()).toBe(true);
    });

    it("refuse des valeurs vides", () => {
        process.env.SUPABASE_URL = "";
        process.env.SUPABASE_SERVICE_ROLE_KEY = "";
        expect(isSupabaseConfigured()).toBe(false);
    });
});
