// Toda la configuración por entorno en un sitio. Sin claves, Faro arranca en MODO DEMO:
// base SQLite con datos inventados y un motor de reglas en lugar del modelo de lenguaje.
import { existsSync, mkdirSync, readFileSync } from 'node:fs'

const RAIZ = new URL('..', import.meta.url).pathname

// .env sencillo (sin dependencias): KEY=valor por línea, lo que ya esté en el entorno manda
if (existsSync(`${RAIZ}.env`)) {
	for (const linea of readFileSync(`${RAIZ}.env`, 'utf8').split('\n')) {
		const m = linea.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
		if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
	}
}

// una variable vacía (como las de .env.example) cuenta como no definida
const env = (nombre, porDefecto) => (process.env[nombre] === undefined || process.env[nombre] === '' ? porDefecto : process.env[nombre])

export const RAIZ_PROYECTO = RAIZ
export const PORT = Number(env('PORT', 8790))
export const HOST = env('HOST', '127.0.0.1')

// Si se define, toda llamada a /api debe traer la cabecera x-faro-secret. Pensado para cuando
// Faro va detrás del servidor de una aplicación web (solo él conoce el secreto).
export const FARO_SECRET = env('FARO_SECRET', '')

export const DATA_DIR = env('FARO_DATA_DIR', `${RAIZ}data`)
mkdirSync(DATA_DIR, { recursive: true })
export const CONOCIMIENTO_DIR = env('FARO_CONOCIMIENTO_DIR', `${RAIZ}conocimiento`)

// --- de dónde salen los datos ---------------------------------------------
// sqlite: data/demo.db (la genera scripts/seed-demo.mjs). supabase: Postgres con RLS.
export const DATOS = env('FARO_DATOS', 'sqlite')
export const SQLITE_PATH = env('FARO_SQLITE_PATH', `${DATA_DIR}/demo.db`)
export const SUPABASE_URL = env('SUPABASE_URL', '')
export const SUPABASE_ANON_KEY = env('SUPABASE_ANON_KEY', '')

// --- quién contesta ---------------------------------------------------------
// claude: Claude Agent SDK con las herramientas MCP. demo: motor de reglas que usa las MISMAS
// herramientas, para poder enseñar el producto sin claves. Por defecto: claude si hay
// credencial, demo si no.
const hayCredencial = Boolean(process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_CODE_OAUTH_TOKEN)
export const MOTOR = env('FARO_MOTOR', hayCredencial ? 'claude' : 'demo')
export const MODEL = env('FARO_MODEL', 'claude-sonnet-4-5')

export const MAX_ROWS = Number(env('FARO_MAX_ROWS', 200))
export const SESSION_TTL_MS = Number(env('FARO_SESSION_TTL_MS', 2 * 60 * 60 * 1000))

// directorio de trabajo del agente: aislado a propósito, no es el repo ni el home
export const WORKSPACE = env('FARO_WORKSPACE', `${DATA_DIR}/workspace`)
mkdirSync(WORKSPACE, { recursive: true })

// --- IA local para textos cortos (borradores de correo, saludos) ------------
// Cualquier servidor compatible con la API de OpenAI (llama.cpp, Ollama, LM Studio...).
// Apagada por defecto: entonces se usa Claude Haiku y, sin credencial, una plantilla.
export const IA_LOCAL = {
	activa: env('FARO_LOCAL_LLM', 'off').toLowerCase() === 'on',
	url: env('FARO_LOCAL_LLM_URL', 'http://127.0.0.1:8080/v1'),
	modelo: env('FARO_LOCAL_LLM_MODEL', 'modelo-local'),
	timeoutMs: Number(env('FARO_LOCAL_LLM_TIMEOUT_MS', 25_000)),
	anthropicUrl: env('ANTHROPIC_BASE_URL', 'https://api.anthropic.com').replace(/\/$/, ''),
	anthropicKey: env('ANTHROPIC_API_KEY', ''),
	modeloRespaldo: env('FARO_RESPALDO_MODEL', 'claude-haiku-4-5'),
	respaldoTimeoutMs: Number(env('FARO_RESPALDO_TIMEOUT_MS', 30_000)),
}

// nombre de la empresa en los textos que redacta la IA (correos)
export const EMPRESA = env('FARO_EMPRESA', 'Inmobiliaria Demo')
