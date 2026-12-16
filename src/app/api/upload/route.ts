/**
 * @openapi
 * /api/upload:
 *   post:
 *     tags:
 *       - Upload
 *     summary: Uploader un fichier vers MinIO
 *     description: |
 *       Upload d'un fichier : PDF/images (max 10 Mo), audio (max 25 Mo), vidéo (max 100 Mo).
 *       Valide le MIME type, les magic bytes et la taille.
 *       Rate-limitée à 20 uploads/heure par utilisateur.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required:
 *               - file
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *     responses:
 *       200:
 *         description: Fichier uploadé avec succès
 *       400:
 *         description: Format non supporté ou taille dépassée
 *       401:
 *         description: Non authentifié
 *       429:
 *         description: Limite d'upload atteinte (20/h)
 *       500:
 *         description: Erreur stockage
 */
import { NextRequest } from "next/server";
import { randomUUID } from "crypto";
import { successResponse, errorResponse, serverErrorResponse } from "@/utils/api-response";
import { rateLimit } from "@/lib/rateLimit";
import { uploadObject, UPLOADS_BUCKET } from "@/lib/object-storage";

type MagicSignature = { offset: number; bytes: number[] };

const MAGIC_BYTES: Record<string, MagicSignature[]> = {
    "image/jpeg": [{ offset: 0, bytes: [0xFF, 0xD8, 0xFF] }],
    "image/png": [{ offset: 0, bytes: [0x89, 0x50, 0x4E, 0x47] }],
    "image/webp": [{ offset: 0, bytes: [0x52, 0x49, 0x46, 0x46] }],
    "application/pdf": [{ offset: 0, bytes: [0x25, 0x50, 0x44, 0x46] }],

    // Vidéo
    "video/mp4": [{ offset: 4, bytes: [0x66, 0x74, 0x79, 0x70] }],
    "video/quicktime": [{ offset: 4, bytes: [0x66, 0x74, 0x79, 0x70] }],
    "video/webm": [{ offset: 0, bytes: [0x1A, 0x45, 0xDF, 0xA3] }],
    "video/ogg": [{ offset: 0, bytes: [0x4F, 0x67, 0x67, 0x53] }],

    // Audio
    "audio/mpeg": [
        { offset: 0, bytes: [0x49, 0x44, 0x33] }, // ID3
        { offset: 0, bytes: [0xFF, 0xFB] },
        { offset: 0, bytes: [0xFF, 0xF3] },
        { offset: 0, bytes: [0xFF, 0xF2] },
    ],
    "audio/mp3": [
        { offset: 0, bytes: [0x49, 0x44, 0x33] },
        { offset: 0, bytes: [0xFF, 0xFB] },
    ],
    "audio/wav": [{ offset: 0, bytes: [0x52, 0x49, 0x46, 0x46] }],
    "audio/x-wav": [{ offset: 0, bytes: [0x52, 0x49, 0x46, 0x46] }],
    "audio/ogg": [{ offset: 0, bytes: [0x4F, 0x67, 0x67, 0x53] }],
    "audio/webm": [{ offset: 0, bytes: [0x1A, 0x45, 0xDF, 0xA3] }],
    "audio/mp4": [{ offset: 4, bytes: [0x66, 0x74, 0x79, 0x70] }],
    "audio/m4a": [{ offset: 4, bytes: [0x66, 0x74, 0x79, 0x70] }],
    "audio/x-m4a": [{ offset: 4, bytes: [0x66, 0x74, 0x79, 0x70] }],
};

function validateMagicBytes(buffer: Buffer, mimeType: string): boolean {
    const signatures = MAGIC_BYTES[mimeType];
    if (!signatures) return false;
    return signatures.some((sig) =>
        sig.bytes.every((byte, i) => buffer[sig.offset + i] === byte)
    );
}

const IMAGE_MAX_SIZE = 10 * 1024 * 1024;
const AUDIO_MAX_SIZE = 25 * 1024 * 1024;
const VIDEO_MAX_SIZE = 100 * 1024 * 1024;

function getMaxSize(mimeType: string): number {
    if (mimeType.startsWith("video/")) return VIDEO_MAX_SIZE;
    if (mimeType.startsWith("audio/")) return AUDIO_MAX_SIZE;
    return IMAGE_MAX_SIZE;
}

function sanitizeFilename(name: string): string {
    return name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
}

export async function POST(request: NextRequest) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const rl = await rateLimit(`upload:${userId}`, 20, 60 * 60);
        if (!rl.allowed) {
            return errorResponse("Limite d'upload atteinte. Réessayez dans 1 heure.", undefined, 429);
        }

        let formData: FormData;
        try {
            formData = await request.formData();
        } catch (error) {
            // Corps multipart tronqué / interrompu : renvoyer une erreur lisible
            // plutôt qu'un 500 générique qui masque la cause.
            console.error("Upload multipart illisible:", error);
            return errorResponse(
                "Fichier illisible ou requête interrompue. Vérifiez la taille du fichier et réessayez.",
                error instanceof Error ? error.message : undefined,
                400
            );
        }

        const file = formData.get("file") as File | null;

        if (!file) return errorResponse("Aucun fichier fourni");

        const allowedTypes = Object.keys(MAGIC_BYTES);

        if (!allowedTypes.includes(file.type)) {
            return errorResponse(
                "Format non supporté. Formats acceptés : PDF, JPEG, PNG, WEBP, MP4, MOV, WebM, Ogg, MP3, WAV, M4A."
            );
        }

        const maxSize = getMaxSize(file.type);
        if (file.size > maxSize) {
            const limitMb = Math.round(maxSize / (1024 * 1024));
            return errorResponse(`Le fichier dépasse la taille maximale autorisée (${limitMb} Mo)`);
        }

        const arrayBuffer = await file.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);

        if (!validateMagicBytes(buffer, file.type)) {
            return errorResponse("Le contenu du fichier ne correspond pas au format déclaré.");
        }

        const ext = file.name.includes(".") ? file.name.split(".").pop() : file.type.split("/")[1];
        const isMedia = file.type.startsWith("video/") || file.type.startsWith("audio/");
        const folder = isMedia ? "media" : "assignments";
        const objectKey = `${folder}/${userId}/${randomUUID()}-${sanitizeFilename(file.name || `file.${ext}`)}`;

        const uploaded = await uploadObject(UPLOADS_BUCKET, objectKey, buffer, file.type);

        return successResponse("Fichier uploadé avec succès", {
            url: uploaded.url,
            public_id: objectKey,
            format: ext,
            size: uploaded.size,
        });
    } catch (error) {
        console.error("Upload error:", error);
        return serverErrorResponse("Erreur lors de l'upload", error instanceof Error ? error.message : undefined);
    }
}
