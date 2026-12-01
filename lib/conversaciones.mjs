// LA CONVERSACIÓN VIVE EN EL SERVIDOR.
//
// Si el navegador fuera el dueño de todo, cerrar o recargar la página mientras el asistente
// responde perdería la respuesta y los mensajes en cola. Así que:
//   - cada mensaje se guarda en disco en cuanto llega (`data/conversaciones/<usuario>/<id>.json`);
//   - la respuesta se genera SEPARADA de la conexión del navegador y se va guardando según
//     llega: si la conexión se cae, el turno sigue y al volver se lee entera;
//   - los mensajes que llegan mientras el asistente responde esperan en una cola por
//     conversación que drena el propio servidor, uno detrás de otro.
// El navegador solo pinta lo que le cuenta `/api/conversacion`.
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'

import { DATA_DIR } from './config.mjs'

const DIR = `${DATA_DIR}/conversaciones`
mkdirSync(DIR, { recursive: true })

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/
export const idSeguro = v => typeof v === 'string' && SAFE_ID.test(v)

const MAX_MENSAJES = 300
const MAX_ACTIVAS_RECUERDO_MS = 6 * 60 * 60 * 1000

// conversaciones cargadas (las que tienen o han tenido actividad desde el arranque)
const memoria = new Map()
// estado de ejecución por conversación: { cola: Trabajo[], corriendo, actual }
const ejecucion = new Map()

const clave = (userId, id) => `${userId}/${id}`
const rutaUsuario = userId => `${DIR}/${userId}`
const rutaConv = (userId, id) => `${rutaUsuario(userId)}/${id}.json`

const escribe = conv => {
	mkdirSync(rutaUsuario(conv.userId), { recursive: true })
	const ruta = rutaConv(conv.userId, conv.id)
	// escritura atómica: un corte a mitad no deja el JSON roto
	writeFileSync(`${ruta}.tmp`, JSON.stringify(conv))
	renameSync(`${ruta}.tmp`, ruta)
}

// guardado con tope de frecuencia: durante el streaming llegan decenas de deltas por segundo
const sucias = new Map()
const marcaSucia = conv => {
	if (sucias.has(conv)) return
	sucias.set(
		conv,
		setTimeout(() => {
			sucias.delete(conv)
			try {
				escribe(conv)
			} catch (err) {
				console.error('[conversaciones] no se pudo guardar', err?.message ?? err)
			}
		}, 800),
	)
}
export const guardaYa = conv => {
	const t = sucias.get(conv)
	if (t) {
		clearTimeout(t)
		sucias.delete(conv)
	}
	try {
		escribe(conv)
	} catch (err) {
		console.error('[conversaciones] no se pudo guardar', err?.message ?? err)
	}
}

const ocupada = (userId, id) => {
	const e = ejecucion.get(clave(userId, id))
	return Boolean(e && (e.corriendo || e.cola.length > 0))
}

// lo que quedó «generando» o «en cola» en disco sin que haya nadie ejecutándolo (el servicio se
// reinició a mitad) no está en marcha: se marca como interrumpido para que no parezca vivo
const reconcilia = conv => {
	if (ocupada(conv.userId, conv.id)) return conv
	let cambiado = false
	for (const m of conv.messages) {
		if (m.estado === 'generando') {
			m.estado = 'interrumpida'
			cambiado = true
		} else if (m.estado === 'cola') {
			m.estado = 'interrumpida'
			cambiado = true
		}
	}
	if (cambiado) guardaYa(conv)
	return conv
}

export const carga = (userId, id) => {
	if (!idSeguro(userId) || !idSeguro(id)) return null
	const k = clave(userId, id)
	const enMemoria = memoria.get(k)
	if (enMemoria) return enMemoria
	try {
		const conv = JSON.parse(readFileSync(rutaConv(userId, id), 'utf8'))
		memoria.set(k, conv)
		return reconcilia(conv)
	} catch {
		return null
	}
}

export const abre = (userId, id) => {
	const existente = carga(userId, id)
	if (existente) return existente
	const conv = {
		id,
		userId,
		creada: Date.now(),
		updatedAt: Date.now(),
		sdkSessionId: null,
		messages: [],
		siguienteId: 1,
	}
	memoria.set(clave(userId, id), conv)
	return conv
}

export const anade = (conv, { role, text, estado }) => {
	const m = { id: conv.siguienteId++, role, text, estado, ts: Date.now() }
	conv.messages.push(m)
	// una conversación eterna no debe crecer sin límite
	if (conv.messages.length > MAX_MENSAJES) conv.messages.splice(0, conv.messages.length - MAX_MENSAJES)
	conv.updatedAt = Date.now()
	marcaSucia(conv)
	return m
}

export const tocado = conv => {
	conv.updatedAt = Date.now()
	marcaSucia(conv)
}

/** ¿hay un turno corriendo o mensajes esperando en esta conversación? */
export const estaOcupada = (userId, id) => ocupada(userId, id)

/**
 * Pone un trabajo en la cola de su conversación y arranca el drenado si no estaba en marcha.
 * `trabajo.ejecuta(señal)` hace el turno; la cola garantiza que en una misma conversación va
 * uno detrás de otro, que es lo que necesita la sesión del agente.
 */
export const planifica = (userId, id, trabajo) => {
	const k = clave(userId, id)
	let e = ejecucion.get(k)
	if (!e) {
		e = { cola: [], corriendo: false, actual: null }
		ejecucion.set(k, e)
	}
	e.cola.push(trabajo)
	if (!e.corriendo) void drena(k, e)
}

const drena = async (k, e) => {
	e.corriendo = true
	try {
		while (e.cola.length > 0) {
			const trabajo = e.cola.shift()
			const controller = new AbortController()
			e.actual = { trabajo, controller }
			try {
				await trabajo.ejecuta(controller.signal)
			} catch (err) {
				console.error('[conversaciones] turno fallido', err?.message ?? err)
			}
			e.actual = null
		}
	} finally {
		e.corriendo = false
		if (e.cola.length === 0) ejecucion.delete(k)
	}
}

/** corta el turno que está respondiendo ahora; lo que haya en cola sigue saliendo */
export const detiene = (userId, id) => {
	const e = ejecucion.get(clave(userId, id))
	if (!e?.actual) return false
	e.actual.controller.abort()
	return true
}

/** la vista que se le cuenta al navegador */
export const vista = conv => ({
	id: conv.id,
	updatedAt: conv.updatedAt,
	enCurso: ocupada(conv.userId, conv.id),
	messages: conv.messages.map(m => ({ id: m.id, role: m.role, text: m.text, estado: m.estado, ts: m.ts })),
})

/** la última conversación de este usuario (la que se recupera al volver a abrir el chat) */
export const ultima = userId => {
	if (!idSeguro(userId)) return null
	try {
		const ficheros = readdirSync(rutaUsuario(userId)).filter(f => f.endsWith('.json'))
		let mejor = null
		for (const f of ficheros) {
			const id = f.slice(0, -5)
			const enMemoria = memoria.get(clave(userId, id))
			const t = enMemoria ? enMemoria.updatedAt : statSync(`${rutaUsuario(userId)}/${f}`).mtimeMs
			if (!mejor || t > mejor.t) mejor = { id, t }
		}
		if (!mejor) return null
		const conv = carga(userId, mejor.id)
		if (!conv) return null
		// lo antiguo y ya terminado no se resucita: el chat arranca limpio
		if (!ocupada(userId, conv.id) && Date.now() - conv.updatedAt > MAX_ACTIVAS_RECUERDO_MS) return null
		return conv
	} catch {
		return null
	}
}
