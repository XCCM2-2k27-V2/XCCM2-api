/**
 * Prépare le stockage MinIO (ou tout stockage compatible S3) utilisé par l'API :
 *  - crée les buckets des documents publiés et des envois s'ils n'existent pas ;
 *  - autorise la lecture publique de leurs fichiers (l'API renvoie des adresses
 *    publiques directes : documents PDF/Word, images, vidéos, photos de profil).
 * L'écriture reste réservée à l'API (clés MINIO_ACCESS_KEY / MINIO_SECRET_KEY).
 *
 * Utilisation : npm run minio:init  (lit le .env du dépôt)
 * Sans effet si Supabase est configuré : c'est alors lui qui stocke les fichiers.
 */
import { createRequire } from "module";
import {
    S3Client,
    HeadBucketCommand,
    CreateBucketCommand,
    PutBucketPolicyCommand,
} from "@aws-sdk/client-s3";

const require = createRequire(import.meta.url);
require("dotenv").config({ quiet: true });

const env = process.env;

// Même règle que src/lib/supabase.ts : les valeurs d'exemple ne comptent pas.
const placeholder = (v) => /your[_-]?project|your-service-role-key|^changeme/i.test(v);
const supaUrl = env.SUPABASE_URL?.trim();
const supaKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
if (supaUrl && supaKey && !placeholder(supaUrl) && !placeholder(supaKey)) {
    console.log("  Supabase est configuré : c'est lui qui stocke les fichiers, MinIO n'est pas préparé.");
    process.exit(0);
}
const endpoint = env.MINIO_ENDPOINT || "http://127.0.0.1:9000";
const buckets = [
    env.MINIO_BUCKET_DOCUMENTS || env.MINIO_BUCKET || "xccm-documents",
    env.MINIO_BUCKET_UPLOADS || "xccm-uploads",
];

if (!env.MINIO_ACCESS_KEY || !env.MINIO_SECRET_KEY) {
    console.error("MINIO_ACCESS_KEY et MINIO_SECRET_KEY doivent être définies dans .env");
    process.exit(1);
}

const s3 = new S3Client({
    endpoint,
    region: env.MINIO_REGION || "us-east-1",
    credentials: { accessKeyId: env.MINIO_ACCESS_KEY, secretAccessKey: env.MINIO_SECRET_KEY },
    forcePathStyle: true,
});

/** Lecture publique des objets uniquement (pas de liste du bucket, pas d'écriture). */
const publicRead = (bucket) =>
    JSON.stringify({
        Version: "2012-10-17",
        Statement: [
            {
                Effect: "Allow",
                Principal: { AWS: ["*"] },
                Action: ["s3:GetObject"],
                Resource: [`arn:aws:s3:::${bucket}/*`],
            },
        ],
    });

for (const bucket of buckets) {
    try {
        await s3.send(new HeadBucketCommand({ Bucket: bucket }));
        console.log(`  bucket ${bucket} : déjà présent`);
    } catch (err) {
        const status = err?.$metadata?.httpStatusCode;
        if (status !== 404 && err?.name !== "NotFound" && err?.name !== "NoSuchBucket") {
            console.error(`  bucket ${bucket} : stockage injoignable ou clés refusées (${err?.name || err})`);
            process.exit(1);
        }
        await s3.send(new CreateBucketCommand({ Bucket: bucket }));
        console.log(`  bucket ${bucket} : créé`);
    }
    await s3.send(new PutBucketPolicyCommand({ Bucket: bucket, Policy: publicRead(bucket) }));
}
console.log(`  stockage prêt (${endpoint})`);
