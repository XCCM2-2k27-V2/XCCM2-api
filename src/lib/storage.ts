import { v4 as uuidv4 } from "uuid";
import { uploadObject, UPLOADS_BUCKET } from "./object-storage";

/**
 * Formats acceptés pour une photo de profil, avec l'extension enregistrée.
 * Le SVG est exclu : il peut contenir du script et serait servi tel quel.
 */
const IMAGE_TYPES: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
};

export class UnsupportedImageError extends Error {
    constructor() {
        super("Format d'image non pris en charge (JPEG, PNG, GIF ou WebP)");
        this.name = "UnsupportedImageError";
    }
}

/**
 * Enregistre une photo de profil dans le stockage objet (MinIO, ou Supabase s'il est
 * configuré), dans le bucket des envois, sous profile_pictures/.
 * Avant, la photo était écrite sur le disque du serveur (public/uploads) : elle était
 * perdue à chaque redéploiement et absente des autres serveurs.
 *
 * @returns Adresse publique complète de l'image (http(s)://…).
 * @throws UnsupportedImageError si le type n'est pas une image JPEG, PNG, GIF ou WebP.
 */
export async function saveProfilePicture(file: File): Promise<string> {
    const extension = IMAGE_TYPES[file.type];
    if (!extension) throw new UnsupportedImageError();

    const buffer = Buffer.from(await file.arrayBuffer());
    const key = `profile_pictures/${uuidv4()}.${extension}`;
    const uploaded = await uploadObject(UPLOADS_BUCKET, key, buffer, file.type);
    return uploaded.url;
}
