#!/usr/bin/env bash
# =============================================================================
#  XCCM2 — Lancement de l'API en local (XCCM2-api)
# =============================================================================
#  Ce script, à lancer AVANT celui du front (lancer-web.sh) :
#    1. vérifie les outils nécessaires (git, Node.js >= 20.9, Docker) et propose
#       d'installer ceux qui manquent ;
#    2. récupère le dépôt XCCM2-api, ou le met à jour avec la version de GitHub ;
#    3. démarre la base MongoDB (replica set rs0), Redis et le stockage de fichiers
#       MinIO dans Docker ;
#    4. crée le fichier .env avec des clés secrètes générées ;
#    5. installe les dépendances npm (à chaque changement de package-lock.json)
#       crée les collections/index (Prisma) et les buckets MinIO ;
#    6. crée une classe de démonstration avec des comptes de test ;
#    7. lance l'API (http://localhost:3001) et le serveur collaboratif (ws://localhost:1234).
#
#  Utilisation :   bash lancer-api.sh [options]
#    --port N              port de l'API (3001 par défaut ; le front l'attend sur 3001)
#    --branche NOM         branche à lancer (main par défaut)
#    --sans-maj            ne met pas à jour le dépôt (par défaut : version de GitHub)
#    --reset-demo         recrée la classe de démonstration à son état de départ
#    --sans-demo           ne crée pas la classe de démonstration
#    --sans-synapse        ne lance pas le serveur d'édition collaborative
#    --installer-seulement prépare tout mais ne lance pas l'API
#    --arreter             arrête les conteneurs MongoDB, Redis et MinIO, puis quitte
#    -y, --oui             répond « oui » à toutes les questions
#    -h, --aide            affiche cette aide
#
#  Variables facultatives : XCCM_API_DIR (dossier du dépôt), XCCM_MONGO_PORT (27017),
#  XCCM_REDIS_PORT (6379), XCCM_MINIO_PORT (9000), XCCM_MINIO_CONSOLE_PORT (9001),
#  XCCM_DOCKER_PREFIX (xccm) si ces ports ou noms sont déjà pris,
#  XCCM_DB_NAME (xccm-db) : nom de la base, utilisé à la création du .env.
#  Console MinIO (fichiers stockés) : http://localhost:9001, identifiants
#  MINIO_ACCESS_KEY / MINIO_SECRET_KEY du .env.
#
#  Linux et macOS. Sous Windows : utiliser WSL 2 (Ubuntu) avec Docker Desktop.
# =============================================================================
set -euo pipefail

REPO_URL="https://github.com/XCCM2-2k27-V2/XCCM2-api.git"
NODE_MIN="20.9.0"
NODE_INSTALL_MAJOR="22"

API_PORT=3001
BRANCH="main"
DO_UPDATE=1; DEMO_MODE="ensure"; WITH_SYNAPSE=1; SETUP_ONLY=0; STOP_ONLY=0; ASSUME_YES=0
while [ $# -gt 0 ]; do
  case "$1" in
    --port) API_PORT="${2:?--port attend un numéro}"; shift ;;
    --branche) BRANCH="${2:?--branche attend un nom}"; shift ;;
    --maj) DO_UPDATE=1 ;;   # ancienne option, la mise à jour est maintenant faite par défaut
    --sans-maj) DO_UPDATE=0 ;;
    --reset-demo) DEMO_MODE="reset" ;;
    --sans-demo) DEMO_MODE="none" ;;
    --sans-synapse) WITH_SYNAPSE=0 ;;
    --installer-seulement) SETUP_ONLY=1 ;;
    --arreter) STOP_ONLY=1 ;;
    -y|--oui) ASSUME_YES=1 ;;
    -h|--aide) sed -n '2,37p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Option inconnue : $1 (voir --aide)"; exit 1 ;;
  esac
  shift
done

CT_PREFIX="${XCCM_DOCKER_PREFIX:-xccm}"
MONGO_CT="$CT_PREFIX-mongo"; REDIS_CT="$CT_PREFIX-redis"
MONGO_PORT="${XCCM_MONGO_PORT:-27017}"; REDIS_PORT="${XCCM_REDIS_PORT:-6379}"
MINIO_CT="$CT_PREFIX-minio"; MINIO_PORT="${XCCM_MINIO_PORT:-9000}"; MINIO_CONSOLE_PORT="${XCCM_MINIO_CONSOLE_PORT:-9001}"
# MinIO n'est plus publié par ses auteurs sur Docker Hub : image Bitnami archivée, figée.
MINIO_IMAGE="${XCCM_MINIO_IMAGE:-bitnamilegacy/minio:2025.7.23-debian-12-r5}"
SCRIPTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE_DIR="$(dirname "$SCRIPTS_DIR")"
# Script rangé dans le dépôt lui-même (dossier scripts/) : c'est ce dépôt qu'on lance.
if [ -f "$BASE_DIR/prisma/schema.prisma" ]; then
  XCCM_API_DIR="${XCCM_API_DIR:-$BASE_DIR}"
  BASE_DIR="$(dirname "$BASE_DIR")"
fi

# --- Affichage ---------------------------------------------------------------
if [ -t 1 ]; then B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; C=$'\033[36m'; N=$'\033[0m'; else B=; G=; Y=; R=; C=; N=; fi
step() { echo; echo "${B}${C}==> $*${N}"; }
ok()   { echo "  ${G}✔${N} $*"; }
warn() { echo "  ${Y}⚠${N} $*"; }
die()  { echo; echo "${R}✖ $*${N}" >&2; exit 1; }
ask()  { # ask "question" -> 0 si oui
  [ "$ASSUME_YES" = 1 ] && return 0
  [ -t 0 ] || return 1
  local r; read -r -p "  $1 [O/n] " r; case "${r:-o}" in [oOyY]*) return 0 ;; *) return 1 ;; esac
}
have() { command -v "$1" >/dev/null 2>&1; }
version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -t. -k1,1n -k2,2n -k3,3n | head -n1)" = "$2" ]; }

OS="$(uname -s)"
apt_install() { # apt_install paquet...
  if have apt-get; then sudo apt-get update -qq && sudo apt-get install -y "$@"; return; fi
  if have dnf; then sudo dnf install -y "$@"; return; fi
  if have brew; then brew install "$@"; return; fi
  return 1
}

# --- Docker ------------------------------------------------------------------
DOCKER=(docker)
check_docker() {
  if ! have docker; then
    warn "Docker n'est pas installé."
    if [ "$OS" = "Linux" ] && have apt-get && ask "Installer Docker maintenant (sudo apt-get install docker.io) ?"; then
      sudo apt-get update -qq && sudo apt-get install -y docker.io
      sudo systemctl enable --now docker >/dev/null 2>&1 || true
      sudo usermod -aG docker "$USER" || true
      warn "Vous avez été ajouté au groupe « docker » : fermez puis rouvrez votre session pour ne plus avoir besoin de sudo."
    else
      die "Installez Docker puis relancez ce script :
    - Linux   : https://docs.docker.com/engine/install/  (ou : sudo apt install docker.io)
    - macOS / Windows : Docker Desktop, https://www.docker.com/products/docker-desktop/"
    fi
  fi
  if docker info >/dev/null 2>&1; then DOCKER=(docker)
  elif have sudo && sudo -n true 2>/dev/null && sudo docker info >/dev/null 2>&1; then DOCKER=(sudo docker)
  elif docker info 2>&1 | grep -qi "permission denied" && have sudo; then
    warn "Votre utilisateur n'a pas accès à Docker : j'utilise sudo (mot de passe demandé)."
    warn "Pour éviter cela : sudo usermod -aG docker \$USER, puis reconnectez-vous."
    sudo docker info >/dev/null 2>&1 || die "Docker ne répond pas, même avec sudo."
    DOCKER=(sudo docker)
  else
    if [ "$OS" = "Linux" ] && have systemctl; then
      warn "Le service Docker ne semble pas démarré, tentative : sudo systemctl start docker"
      sudo systemctl start docker && sleep 2
      docker info >/dev/null 2>&1 && DOCKER=(docker) && { ok "Docker opérationnel"; return; }
      sudo docker info >/dev/null 2>&1 && DOCKER=(sudo docker) && { ok "Docker opérationnel (avec sudo)"; return; }
    fi
    die "Docker est installé mais ne répond pas. Démarrez Docker (ou Docker Desktop) puis relancez."
  fi
  ok "Docker opérationnel"
}
dk() { "${DOCKER[@]}" "$@"; }
ct_exists()  { dk container inspect "$1" >/dev/null 2>&1; }
ct_running() { [ "$(dk container inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = "true" ]; }

port_free() { # port_free N -> 0 si libre (teste via Node, portable)
  node -e "const s=require('net').createServer();s.once('error',()=>process.exit(1));s.once('listening',()=>s.close(()=>process.exit(0)));s.listen($1)" 2>/dev/null
}

# --- Arrêt seul --------------------------------------------------------------
if [ "$STOP_ONLY" = 1 ]; then
  check_docker
  for c in "$MONGO_CT" "$REDIS_CT" "$MINIO_CT"; do ct_running "$c" && dk stop "$c" >/dev/null && ok "$c arrêté" || ok "$c déjà arrêté"; done
  exit 0
fi

echo "${B}XCCM2 — préparation et lancement de l'API${N}"

# --- 1. Outils -----------------------------------------------------------------
step "1/7 Vérification des outils"
if ! have git; then
  warn "git n'est pas installé."
  ask "L'installer maintenant ?" && apt_install git || die "Installez git (https://git-scm.com/downloads) puis relancez."
fi
ok "git $(git --version | awk '{print $3}')"

load_nvm() { export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"; [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" && return 0; return 1; }
node_ok() { have node && version_ge "$(node -v | sed 's/^v//')" "$NODE_MIN"; }
if ! node_ok; then
  load_nvm && nvm use --silent "$NODE_INSTALL_MAJOR" >/dev/null 2>&1 || true
fi
if ! node_ok; then
  if have node; then warn "Node.js $(node -v) est trop ancien (il faut au moins $NODE_MIN)."; else warn "Node.js n'est pas installé."; fi
  if ask "Installer Node.js $NODE_INSTALL_MAJOR avec nvm (dans votre dossier personnel, sans sudo) ?"; then
    if ! load_nvm; then
      have curl || apt_install curl || die "curl est nécessaire pour installer nvm."
      curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash >/dev/null
      load_nvm || die "Échec de l'installation de nvm."
    fi
    nvm install "$NODE_INSTALL_MAJOR" >/dev/null && nvm alias default "$NODE_INSTALL_MAJOR" >/dev/null && nvm use --silent "$NODE_INSTALL_MAJOR"
    node_ok || die "Node.js n'a pas pu être installé."
  else
    die "Installez Node.js $NODE_INSTALL_MAJOR (https://nodejs.org) puis relancez."
  fi
fi
ok "Node.js $(node -v), npm $(npm -v)"
check_docker

# --- 2. Dépôt ------------------------------------------------------------------
step "2/7 Dépôt XCCM2-api"
API_DIR="${XCCM_API_DIR:-}"
if [ -z "$API_DIR" ]; then
  for d in "$BASE_DIR/XCCM2-api" "$BASE_DIR/XCCM2-API"; do [ -f "$d/prisma/schema.prisma" ] && API_DIR="$d" && break; done
fi
if [ -z "$API_DIR" ]; then
  API_DIR="$BASE_DIR/XCCM2-api"
  echo "  Clonage de $REPO_URL (branche $BRANCH) dans $API_DIR"
  git clone --branch "$BRANCH" "$REPO_URL" "$API_DIR" || die "Échec du clonage. Avez-vous accès au dépôt ? (git config --global credential.helper store, puis réessayez)"
fi
[ -f "$API_DIR/prisma/schema.prisma" ] || die "$API_DIR ne ressemble pas au dépôt de l'API."
cd "$API_DIR"
ok "Dossier : $API_DIR (branche $(git branch --show-current 2>/dev/null || echo '?'))"
# update_repo URL BRANCHE : aligne le dossier sur la version de GitHub, sans jamais
# écraser un travail local (modifications non commitées, autre branche, commits locaux).
update_repo() {
  local url="$1" branch="$2" current
  current="$(git branch --show-current 2>/dev/null || true)"
  # package-lock.json modifié seul : c'est npm install qui l'a réécrit, pas un travail local.
  if [ "$(git status --porcelain --untracked-files=no)" = " M package-lock.json" ]; then
    git checkout --quiet -- package-lock.json
  fi
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    warn "Modifications locales présentes : mise à jour ignorée (version locale lancée)."; return
  fi
  if [ "$current" != "$branch" ]; then
    if git show-ref --verify --quiet "refs/heads/$branch" || git ls-remote --exit-code --heads "$url" "$branch" >/dev/null 2>&1; then
      warn "Le dossier était sur la branche « ${current:-?} » : passage sur « $branch »."
      git fetch --quiet "$url" "$branch" || { warn "GitHub injoignable : version locale lancée."; return; }
      if git show-ref --verify --quiet "refs/heads/$branch"; then git switch --quiet "$branch" || { warn "Changement de branche impossible : version locale lancée."; return; }
      else git switch --quiet -c "$branch" FETCH_HEAD || { warn "Changement de branche impossible : version locale lancée."; return; }; fi
    else
      warn "Branche « $branch » introuvable : version locale lancée."; return
    fi
  fi
  local before; before="$(git rev-parse --short HEAD)"
  if ! git fetch --quiet "$url" "$branch"; then warn "GitHub injoignable : version locale lancée ($before)."; return; fi
  if git merge --ff-only --quiet FETCH_HEAD 2>/dev/null; then
    local after; after="$(git rev-parse --short HEAD)"
    if [ "$before" = "$after" ]; then ok "Déjà à jour avec GitHub ($after)"; else ok "Mis à jour avec GitHub : $before → $after"; fi
  else
    warn "Des commits locaux divergent de GitHub : mise à jour ignorée (version locale lancée)."
  fi
}
if [ "$DO_UPDATE" = 1 ]; then update_repo "$REPO_URL" "$BRANCH"; else ok "Mise à jour ignorée (--sans-maj)"; fi

# --- 3. MongoDB et Redis -----------------------------------------------------------
step "3/7 Base de données (MongoDB), cache (Redis) et stockage de fichiers (MinIO) dans Docker"
start_ct() { # start_ct nom port_hôte port_conteneur dossier_données variable_port image [args...]
  local name="$1" hport="$2" cport="$3" vol="$4" var="$5" image="$6"; shift 6
  if ct_running "$name"; then ok "$name déjà démarré"; return; fi
  if ct_exists "$name"; then dk start "$name" >/dev/null && ok "$name redémarré"; return; fi
  port_free "$hport" || die "Le port $hport est déjà utilisé (une autre base locale ?). Libérez-le ou relancez avec $var=<autre port>."
  echo "  Création du conteneur $name ($image)…"
  dk run -d --name "$name" --restart unless-stopped -p "$hport:$cport" -v "$name-data:$vol" "$image" "$@" >/dev/null
  ok "$name créé"
}
start_ct "$MONGO_CT" "$MONGO_PORT" 27017 /data/db XCCM_MONGO_PORT mongo:7 --replSet rs0 --bind_ip_all
start_ct "$REDIS_CT" "$REDIS_PORT" 6379 /data XCCM_REDIS_PORT redis:7

echo "  Attente de MongoDB…"
for i in $(seq 1 60); do dk exec "$MONGO_CT" mongosh --quiet --eval "db.runCommand({ping:1}).ok" >/dev/null 2>&1 && break; sleep 1; [ "$i" = 60 ] && die "MongoDB ne répond pas (docker logs $MONGO_CT)."; done
dk exec "$MONGO_CT" mongosh --quiet --eval "try { rs.status().ok } catch (e) { rs.initiate({ _id: 'rs0', members: [{ _id: 0, host: 'localhost:27017' }] }).ok }" >/dev/null
for i in $(seq 1 30); do [ "$(dk exec "$MONGO_CT" mongosh --quiet --eval 'db.hello().isWritablePrimary' 2>/dev/null)" = "true" ] && break; sleep 1; [ "$i" = 30 ] && die "Le replica set MongoDB ne devient pas primaire."; done
ok "MongoDB prêt (replica set rs0, port $MONGO_PORT)"
for i in $(seq 1 20); do [ "$(dk exec "$REDIS_CT" redis-cli ping 2>/dev/null)" = "PONG" ] && break; sleep 1; [ "$i" = 20 ] && die "Redis ne répond pas."; done
ok "Redis prêt (port $REDIS_PORT)"

# MinIO : stockage des documents publiés, des fichiers envoyés depuis l'éditeur et des
# photos de profil. Ses identifiants sont ceux du .env (MINIO_ACCESS_KEY / MINIO_SECRET_KEY) ;
# à la première création, ils sont générés puis écrits dans le .env à l'étape suivante.
env_value() { [ -f .env ] || return 0; sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}\$/\1/p" .env | head -n1; return 0; }
MINIO_USER="$(env_value MINIO_ACCESS_KEY)"; MINIO_USER="${MINIO_USER:-xccm-minio}"
MINIO_PASSWORD="$(env_value MINIO_SECRET_KEY)"; MINIO_PASSWORD="${MINIO_PASSWORD:-$(node -e 'console.log(require("crypto").randomBytes(16).toString("hex"))')}"
if ct_running "$MINIO_CT"; then ok "$MINIO_CT déjà démarré"
elif ct_exists "$MINIO_CT"; then dk start "$MINIO_CT" >/dev/null && ok "$MINIO_CT redémarré"
else
  port_free "$MINIO_PORT" || die "Le port $MINIO_PORT est déjà utilisé. Libérez-le ou relancez avec XCCM_MINIO_PORT=<autre port>."
  port_free "$MINIO_CONSOLE_PORT" || die "Le port $MINIO_CONSOLE_PORT est déjà utilisé. Libérez-le ou relancez avec XCCM_MINIO_CONSOLE_PORT=<autre port>."
  echo "  Création du conteneur $MINIO_CT ($MINIO_IMAGE)…"
  dk run -d --name "$MINIO_CT" --restart unless-stopped \
    -p "$MINIO_PORT:9000" -p "$MINIO_CONSOLE_PORT:9001" -v "$MINIO_CT-data:/bitnami/minio/data" \
    -e MINIO_ROOT_USER="$MINIO_USER" -e MINIO_ROOT_PASSWORD="$MINIO_PASSWORD" "$MINIO_IMAGE" >/dev/null \
    || die "Impossible de créer le conteneur MinIO (image $MINIO_IMAGE)."
  ok "$MINIO_CT créé"
fi
for i in $(seq 1 60); do
  node -e "fetch('http://127.0.0.1:$MINIO_PORT/minio/health/live').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" && break
  sleep 1; [ "$i" = 60 ] && die "MinIO ne répond pas (docker logs $MINIO_CT)."
done
ok "MinIO prêt (port $MINIO_PORT, console http://localhost:$MINIO_CONSOLE_PORT)"

# --- 4. Fichier .env ---------------------------------------------------------------
step "4/7 Configuration (.env)"
# set_env FICHIER CLE VALEUR : remplace ou ajoute la ligne CLE="VALEUR"
set_env() { node -e '
const fs=require("fs");const [f,k,v]=process.argv.slice(1);
let s=fs.existsSync(f)?fs.readFileSync(f,"utf8"):"";const line=`${k}="${v}"`;
const re=new RegExp(`^${k}=.*$`,"m");s=re.test(s)?s.replace(re,()=>line):s.replace(/\n?$/,"\n")+line+"\n";fs.writeFileSync(f,s);' "$@"; }
secret() { node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))'; }
if [ ! -f .env ]; then
  [ -f .env.example ] && cp .env.example .env || : > .env
  set_env .env DATABASE_URL "mongodb://localhost:$MONGO_PORT/${XCCM_DB_NAME:-xccm-db}?replicaSet=rs0&directConnection=true"
  set_env .env REDIS_URL "redis://localhost:$REDIS_PORT"
  set_env .env JWT_SECRET "$(secret)"
  set_env .env NEXTAUTH_SECRET "$(secret)"
  set_env .env PLUGIN_API_SECRET "$(secret)"
  set_env .env CRON_SECRET "$(secret)"
  set_env .env NODE_ENV "development"
  set_env .env PORT "$API_PORT"
  set_env .env NEXTAUTH_URL "http://localhost:$API_PORT"
  # Stockage de fichiers : le MinIO lancé ci-dessus (pas de Supabase en local).
  set_env .env SUPABASE_URL ""
  set_env .env SUPABASE_SERVICE_ROLE_KEY ""
  set_env .env MINIO_ENDPOINT "http://127.0.0.1:$MINIO_PORT"
  set_env .env MINIO_PUBLIC_URL "http://localhost:$MINIO_PORT"
  set_env .env MINIO_ACCESS_KEY "$MINIO_USER"
  set_env .env MINIO_SECRET_KEY "$MINIO_PASSWORD"
  ok ".env créé avec des clés secrètes générées"
else
  ok ".env existant conservé"
fi
# Réglages ajoutés depuis (assistant IA) : complétés s'ils manquent, jamais modifiés.
add_env_if_missing() { grep -q "^$1=" .env || { set_env .env "$1" "$2"; ok "$1 ajouté au .env ($2)"; }; }
add_env_if_missing AI_PROVIDER "mistral"
add_env_if_missing AI_RATE_LIMIT "20"
add_env_if_missing AI_RATE_WINDOW_SEC "600"
# Stockage MinIO (ajouté depuis) : un .env plus ancien peut ne pas avoir ces variables.
add_env_if_missing MINIO_ENDPOINT "http://127.0.0.1:$MINIO_PORT"
add_env_if_missing MINIO_PUBLIC_URL "http://localhost:$MINIO_PORT"
add_env_if_missing MINIO_BUCKET_DOCUMENTS "xccm-documents"
add_env_if_missing MINIO_BUCKET_UPLOADS "xccm-uploads"
grep -q '^MINIO_ACCESS_KEY=..' .env || set_env .env MINIO_ACCESS_KEY "$MINIO_USER"
grep -q '^MINIO_SECRET_KEY=..' .env || set_env .env MINIO_SECRET_KEY "$MINIO_PASSWORD"
grep -q '^JWT_SECRET=..' .env || die "JWT_SECRET est vide dans .env : renseignez-le (ou supprimez .env pour le régénérer)."
grep -q '^DATABASE_URL=..' .env || die "DATABASE_URL est vide dans .env."
# La suite modifie le schéma et crée des comptes de démonstration au mot de passe public :
# jamais sur une base hébergée.
grep -Eq '^DATABASE_URL="?mongodb://([^@/]*@)?(localhost|127\.0\.0\.1)[:/]' .env || die "DATABASE_URL (dans .env) ne désigne pas une base locale : ce script ne touche qu'à une base sur votre PC.
   Renommez ce .env (par exemple en .env.distant) puis relancez : un .env local sera créé."

# --- 5. Dépendances et schéma ---------------------------------------------------
step "5/7 Dépendances npm et schéma de la base"
# Empreinte de package.json + package-lock.json : toute dépendance ajoutée sur GitHub
# (ex. après une fusion) déclenche une réinstallation, quelle que soit la date des fichiers.
deps_hash() { cat package.json package-lock.json 2>/dev/null | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(require("crypto").createHash("sha256").update(d).digest("hex")))'; }
DEPS_STAMP="node_modules/.xccm-deps"
if [ ! -d node_modules ] || [ "$(cat "$DEPS_STAMP" 2>/dev/null)" != "$(deps_hash)" ]; then
  echo "  Installation des dépendances (quelques minutes la première fois)…"
  npm ci --no-audit --no-fund --loglevel=error || npm install --no-audit --no-fund --loglevel=error || die "Échec de l'installation des dépendances (voir ci-dessus)."
  deps_hash > "$DEPS_STAMP"
  ok "Dépendances installées"
else
  ok "Dépendances déjà à jour"
fi
npx --no-install prisma generate >/dev/null || die "Échec de « prisma generate »."
ok "Client Prisma généré"
PUSH_LOG="$(mktemp)"
if npx --no-install prisma db push --skip-generate >"$PUSH_LOG" 2>&1; then
  ok "Collections et index MongoDB synchronisés"
else
  cat "$PUSH_LOG"; rm -f "$PUSH_LOG"
  die "Échec de « prisma db push » : le schéma de la base n'a pas pu être mis à jour (voir ci-dessus)."
fi
rm -f "$PUSH_LOG"
npm run --silent minio:init || die "Échec de la préparation de MinIO (voir ci-dessus).
   Si les clés du .env ne correspondent plus au conteneur : docker rm -f $MINIO_CT, puis relancez
   (les fichiers déjà stockés restent dans le volume $MINIO_CT-data)."
ok "Buckets MinIO prêts"

# --- 6. Données de démonstration -------------------------------------------------
step "6/7 Classe de démonstration"
if [ "$DEMO_MODE" = "none" ]; then
  ok "Ignorée (--sans-demo)"
else
  SEED_FILE="$(mktemp "${TMPDIR:-/tmp}/xccm-demo-XXXXXX.mts")"
  trap 'rm -f "$SEED_FILE"' EXIT
  cat > "$SEED_FILE" <<'SEED'
// Classe de démonstration : 1 enseignant, 3 étudiants, 5 notions, 6 semaines d'historique.
import { createRequire } from "module";
import crypto from "crypto";
const API = process.env.XCCM_API_DIR!;
const req = createRequire(API + "/package.json");
const { PrismaClient } = req("@prisma/client");
const bcrypt = req("bcryptjs");
req("dotenv").config({ path: API + "/.env", quiet: true });
const prisma = new PrismaClient();
const mode = process.env.DEMO_MODE;

if (mode === "ensure" && (await prisma.user.findUnique({ where: { email: "e2e-prof@xccm.local" } }))) {
  console.log("  déjà présente (--reset-demo pour la recréer)");
  await prisma.$disconnect(); process.exit(0);
}
// Nettoyage des données de démo existantes (comptes e2e-…)
const ids = async (m: any, where: any, key: string) => (await m.findMany({ where, select: { [key]: true } })).map((x: any) => x[key]);
const uids = await ids(prisma.user, { email: { startsWith: "e2e-" } }, "user_id");
const cids = await ids(prisma.classroom, { teacher_id: { in: uids } }, "id");
const pids = await ids(prisma.project, { owner_id: { in: uids } }, "pr_id");
const eids = await ids(prisma.exercise, { creator_id: { in: uids } }, "id");
const aids = await ids(prisma.assignment, { classroom_id: { in: cids } }, "id");
await prisma.notification.deleteMany({ where: { OR: [{ user_id: { in: uids } }, ...cids.map((id: string) => ({ link: { contains: id } }))] } });
await prisma.learningActivity.deleteMany({ where: { OR: [{ classroom_id: { in: cids } }, { student_id: { in: uids } }] } });
await prisma.submission.deleteMany({ where: { OR: [{ exercise_id: { in: eids } }, { student_id: { in: uids } }] } });
await prisma.exercise.deleteMany({ where: { id: { in: eids } } });
await prisma.assignmentSubmission.deleteMany({ where: { OR: [{ assignment_id: { in: aids } }, { student_id: { in: uids } }] } });
await prisma.assignment.deleteMany({ where: { id: { in: aids } } });
await prisma.classroomProject.deleteMany({ where: { classroom_id: { in: cids } } });
await prisma.enrollment.deleteMany({ where: { OR: [{ classroom_id: { in: cids } }, { student_id: { in: uids } }] } });
await prisma.classroom.deleteMany({ where: { id: { in: cids } } });
for (const m of ["notion", "paragraph", "chapter", "part"]) await (prisma as any)[m].deleteMany({ where: { owner_id: { in: uids } } });
await prisma.document.deleteMany({ where: { pr_source: { in: pids } } });
await prisma.project.deleteMany({ where: { pr_id: { in: pids } } });
await prisma.user.deleteMany({ where: { user_id: { in: uids } } });

const password = await bcrypt.hash("Demo2026!", 10);
const user = (key: string, firstname: string, lastname: string) => prisma.user.create({ data: { email: `e2e-${key}@xccm.local`, password, firstname, lastname } });
const T = await user("prof", "Paul", "Enseignant");
const A = await user("alice", "Alice", "Martin");
const B = await user("bruno", "Bruno", "Kamga");
const C = await user("chloe", "Chloé", "Ngo");
const pr = await prisma.project.create({ data: { pr_name: "e2e-demo", owner_id: T.user_id } });
const part = await prisma.part.create({ data: { part_title: "Les bases", part_number: 1, parent_pr: pr.pr_id, owner_id: T.user_id } });
const ch = await prisma.chapter.create({ data: { chapter_title: "Variables", chapter_number: 1, parent_part: part.part_id, owner_id: T.user_id } });
const pa = await prisma.paragraph.create({ data: { para_name: "Introduction", para_number: 1, parent_chapter: ch.chapter_id, owner_id: T.user_id } });
const mk = (name: string, n: number, para: any) => prisma.notion.create({ data: { notion_name: name, notion_number: n, notion_content: `<p>${name}.</p>`, parent_para: para.para_id, owner_id: T.user_id } });
const n1 = await mk("Qu'est-ce qu'une variable ?", 1, pa);
const n2 = await mk("Types de base", 2, pa);
const n3 = await mk("Portée", 3, pa);
const ch2 = await prisma.chapter.create({ data: { chapter_title: "Fonctions", chapter_number: 2, parent_part: part.part_id, owner_id: T.user_id } });
const pa2 = await prisma.paragraph.create({ data: { para_name: "Définir", para_number: 1, parent_chapter: ch2.chapter_id, owner_id: T.user_id } });
const n4 = await mk("Récursivité", 1, pa2);
await mk("Fonctions anonymes", 2, pa2);
const doc = await prisma.document.create({ data: { doc_name: "e2e-demo", pages: 1, doc_size: 1, url_content: "x", pr_source: pr.pr_id } });
const cl = await prisma.classroom.create({ data: { name: "Classe démo suivi", join_code: "DEMO2026", teacher_id: T.user_id } });
const ago = (weeks: number, extraH = 0) => new Date(Date.now() - weeks * 7 * 864e5 + extraH * 3600e3);
for (const s of [A, B]) await prisma.enrollment.create({ data: { student_id: s.user_id, classroom_id: cl.id, enrolled_at: ago(6) } });
await prisma.enrollment.create({ data: { student_id: C.user_id, classroom_id: cl.id, enrolled_at: ago(4) } });
await prisma.classroomProject.create({ data: { classroom_id: cl.id, project_id: pr.pr_id, doc_id: doc.doc_id } });
const ex = await prisma.exercise.create({ data: { type: "QCU", title: "QCU variables", parameters: {}, settings: { points: 20 }, notion_id: n1.notion_id, creator_id: T.user_id } });
const ex2 = await prisma.exercise.create({ data: { type: "QCU", title: "QCU types", parameters: {}, settings: {}, notion_id: n2.notion_id, creator_id: T.user_id } });
const ex3 = await prisma.exercise.create({ data: { type: "QCU", title: "QCU récursivité", parameters: {}, settings: {}, notion_id: n4.notion_id, creator_id: T.user_id } });
const subs: [any, any, number, number][] = [[B, ex, 16, 0], [A, ex, 4, 4], [A, ex, 8, 3], [A, ex2, 3, 2], [B, ex2, 9, 2], [A, ex2, 7, 1], [A, ex3, 2, 1], [A, ex3, 3, 1], [B, ex3, 4, 1]];
for (const [s, e, score, w] of subs) await prisma.submission.create({ data: { answers: {}, score, student_id: s.user_id, exercise_id: e.id, submitted_at: ago(w) } });
const visit = (s: any, w: number, type: string, notion: any, duration_s: number) => prisma.learningActivity.create({ data: {
  visit_id: crypto.randomUUID(), type, student_id: s.user_id, classroom_id: cl.id, doc_id: doc.doc_id, project_id: pr.pr_id,
  notion_id: notion?.notion_id ?? null, duration_s, started_at: ago(w), last_seen: ago(w, 1) } });
const reads: [any, number, any, number][] = [[A, 5, n1, 300], [A, 4, n2, 240], [B, 4, n1, 120], [A, 3, n3, 600], [B, 2, n2, 90], [B, 1, n3, 30], [A, 1, n1, 200], [A, 1, n4, 120], [B, 1, n4, 120]];
for (const [s, w, n, d] of reads) { await visit(s, w, "DOCUMENT_OPEN", null, d + 60); await visit(s, w, "NOTION_READ", n, d); }
const d1 = await prisma.assignment.create({ data: { title: "Exposé sur les types", due_date: ago(0.5), max_points: 20, classroom_id: cl.id } });
const d2 = await prisma.assignment.create({ data: { title: "Mini-projet", due_date: new Date(Date.now() + 7 * 864e5), classroom_id: cl.id } });
await prisma.assignmentSubmission.create({ data: { content: "Mon exposé", score: 14, assignment_id: d1.id, student_id: A.user_id } });
await prisma.assignmentSubmission.create({ data: { content: "Mon mini-projet", score: null, assignment_id: d2.id, student_id: A.user_id } });
console.log(mode === "reset" ? "  recréée à son état de départ" : "  créée");
await prisma.$disconnect();
SEED
  if XCCM_API_DIR="$API_DIR" DEMO_MODE="$DEMO_MODE" npx --no-install tsx "$SEED_FILE" 2>&1 | grep -vi "deprecat"; then
    ok "Classe « Classe démo suivi » (code DEMO2026)"
  else
    warn "La classe de démonstration n'a pas pu être créée (l'API fonctionne quand même)."
  fi
  rm -f "$SEED_FILE"
fi

# --- 7. Lancement --------------------------------------------------------------------
step "7/7 Lancement"
if [ "$SETUP_ONLY" = 1 ]; then ok "Tout est prêt. Relancez sans --installer-seulement pour démarrer l'API."; exit 0; fi
ALT_PORT=3011; [ "$API_PORT" = 3011 ] && ALT_PORT=3012
port_free "$API_PORT" || die "Le port $API_PORT est déjà utilisé. Arrêtez le programme qui l'occupe ou utilisez --port $ALT_PORT
   (il faudra alors lancer le front avec : bash lancer-web.sh --api http://localhost:$ALT_PORT)."
# Le front peut tourner sur les ports 3000 à 3005 : on les autorise tous (CORS).
ORIGINS=""; for p in 3000 3001 3002 3003 3004 3005; do ORIGINS="$ORIGINS,http://localhost:$p,http://127.0.0.1:$p"; done
export ALLOWED_ORIGINS="${ORIGINS#,}" PORT="$API_PORT"

# Arrêt propre : Ctrl+C arrête l'API ET le serveur collaboratif (avec tous leurs sous-processus).
SYN_PID=""; DEV_PID=""
kill_tree() { local c; for c in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$c"; done; kill "$1" 2>/dev/null || true; }
cleanup() {
  trap - EXIT INT TERM
  for p in $DEV_PID $SYN_PID; do kill_tree "$p"; done
  echo; echo "  API arrêtée. (Conteneurs toujours démarrés : bash $(basename "$0") --arreter)"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
if [ "$WITH_SYNAPSE" = 1 ]; then
  if port_free 1234; then
    SYN_LOG="${TMPDIR:-/tmp}/xccm-synapse.log"
    PORT=1234 npx --no-install tsx src/synapse/server.ts > "$SYN_LOG" 2>&1 &
    SYN_PID=$!
    ok "Serveur collaboratif : ws://localhost:1234 (journal : $SYN_LOG)"
  else
    warn "Port 1234 occupé : serveur collaboratif non lancé (déjà démarré ailleurs ?)."
  fi
fi

cat <<EOF

  ${B}API : http://localhost:$API_PORT${N}   (documentation : http://localhost:$API_PORT/docs)
  Lancez maintenant le front dans un AUTRE terminal :  ${B}bash $SCRIPTS_DIR/lancer-web.sh${N}

  Comptes de démonstration (mot de passe : ${B}Demo2026!${N})
    enseignant : e2e-prof@xccm.local
    étudiants  : e2e-alice@xccm.local, e2e-bruno@xccm.local, e2e-chloe@xccm.local
  Vous pouvez aussi créer votre propre compte depuis la page d'inscription.

  Ctrl+C pour arrêter l'API. Les conteneurs restent démarrés : bash $(basename "$0") --arreter pour les arrêter.

EOF
npm run dev -- -p "$API_PORT" &
DEV_PID=$!
wait "$DEV_PID"
