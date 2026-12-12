process.env.DATABASE_URL = "mongodb://localhost:27017/test";
process.env.JWT_SECRET = "test-secret-at-least-32-chars-long!!";
process.env.REDIS_URL = "redis://localhost:6379";
process.env.MINIO_ENDPOINT = "http://127.0.0.1:9000";
process.env.MINIO_ACCESS_KEY = "test-minio-key";
process.env.MINIO_SECRET_KEY = "test-minio-secret";
process.env.MINIO_PUBLIC_URL = "http://localhost/storage";

// Tests indépendants du fournisseur IA du .env local : Prisma charge le .env à l'import,
// mais sans écraser les variables déjà définies ici.
process.env.AI_PROVIDER = "mistral";
process.env.AI_BASE_URL = "";
