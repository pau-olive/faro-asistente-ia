// IA LOCAL para textos cortos (borradores de correo, saludos, resúmenes) con Claude Haiku de
// respaldo y, en modo demo, una plantilla.
//
// El chat en vivo NO pasa por aquí: sigue con el modelo grande, que es el que sabe consultar la
// base. Esto es para lo repetitivo, donde un modelo local en un equipo de la oficina sale gratis.
//
// Tres cosas que importan:
//
// 1. UNA petición a la vez. Un llama-server con una sola ranura no atiende dos peticiones en
//    paralelo: las pone en cola por dentro y las dos tardan el doble. El semáforo de aquí abajo
//    es por proceso, que es donde se puede garantizar, y es la razón de centralizar la
//    redacción en este servicio en vez de que cada proceso llame al modelo por su cuenta.
// 2. El razonamiento se recorta con `reasoning_effort: 'low'`: con modelos pequeños que
//    «piensan», sin esto la mitad de los tokens son razonamiento y tarda casi el doble. El
//    razonamiento que venga se tira: solo se usa `content`.
// 3. Si la local no contesta a tiempo, da error o está apagada, se va a Haiku por la API de
//    Anthropic. Sin credencial (modo demo), `plantilla` deja un texto marcado como tal.
import { IA_LOCAL } from './config.mjs'

const log = (...args) => console.log(new Date().toISOString(), ...args)

// --- semáforo: una sola petición viva contra la local ----------------------

let cola = Promise.resolve()
let enEspera = 0

/** `fn` se ejecuta cuando la local esté libre. Devuelve lo que devuelva `fn`. */
const enTurno = async fn => {
	enEspera++
	// se encadena a lo que haya en curso, pase lo que pase con ello
	const mio = cola.then(fn, fn)
	// la cadena guarda solo el «ya he terminado», nunca el error ni el valor
	cola = mio.then(
		() => undefined,
		() => undefined,
	)
	try {
		return await mio
	} finally {
		enEspera--
	}
}

/** cuántas peticiones hay esperando o corriendo contra la local ahora mismo */
export const localOcupada = () => enEspera > 0

const conTiempoLimite = async (url, opciones, ms) => {
	const corta = new AbortController()
	const reloj = setTimeout(() => corta.abort(), ms)
	try {
		return await fetch(url, { ...opciones, signal: corta.signal })
	} finally {
		clearTimeout(reloj)
	}
}

// --- la local -------------------------------------------------------------

const pideALaLocal = async ({ sistema, prompt, maxTokens, temperatura }) => {
	const res = await conTiempoLimite(
		`${IA_LOCAL.url}/chat/completions`,
		{
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				model: IA_LOCAL.modelo,
				// ver el punto 2 de la cabecera
				reasoning_effort: 'low',
				max_tokens: maxTokens,
				temperature: temperatura,
				messages: [
					...(sistema ? [{ role: 'system', content: sistema }] : []),
					{ role: 'user', content: prompt },
				],
			}),
		},
		IA_LOCAL.timeoutMs,
	)
	if (!res.ok) throw new Error(`local http ${res.status}`)
	const json = await res.json()
	const texto = json?.choices?.[0]?.message?.content
	if (typeof texto !== 'string' || texto.trim() === '') throw new Error('local sin texto')
	// el modelo local a veces deja los marcadores de su plantilla de chat en el contenido
	const limpio = texto.replace(/<\|[a-z_]+\|>/g, '').trim()
	if (limpio === '') throw new Error('local sin texto')
	return limpio
}

// --- el respaldo: Haiku por la API de Anthropic -----------------------------

const pideAHaiku = async ({ sistema, prompt, maxTokens, temperatura }) => {
	if (!IA_LOCAL.anthropicKey) throw new Error('sin credencial de respaldo')
	const res = await conTiempoLimite(
		`${IA_LOCAL.anthropicUrl}/v1/messages`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-api-key': IA_LOCAL.anthropicKey,
				'anthropic-version': '2023-06-01',
			},
			body: JSON.stringify({
				model: IA_LOCAL.modeloRespaldo,
				max_tokens: maxTokens,
				temperature: temperatura,
				...(sistema ? { system: sistema } : {}),
				messages: [{ role: 'user', content: prompt }],
			}),
		},
		IA_LOCAL.respaldoTimeoutMs,
	)
	if (!res.ok) throw new Error(`haiku http ${res.status}`)
	const json = await res.json()
	const texto = (json?.content ?? [])
		.filter(b => b?.type === 'text')
		.map(b => b.text)
		.join('')
		.trim()
	if (texto === '') throw new Error('haiku sin texto')
	return texto
}

/**
 * Redacta un texto corto. Devuelve `{ texto, modelo, ms, respaldo }` — `modelo` es el que de
 * verdad ha contestado, que es lo que luego se puede mirar en el diario.
 *
 * `tarea` es solo una etiqueta para el diario («saludo», «borrador-correo»…).
 * `plantilla` (opcional) es la función que da el texto cuando no hay ningún modelo disponible.
 */
export const redacta = async ({
	tarea,
	sistema = '',
	prompt,
	maxTokens = 700,
	temperatura = 0.3,
	plantilla = null,
}) => {
	const peticion = { sistema, prompt, maxTokens, temperatura }
	const arranque = Date.now()

	if (IA_LOCAL.activa) {
		try {
			const texto = await enTurno(() => pideALaLocal(peticion))
			const ms = Date.now() - arranque
			log(`[ia-local] ${tarea} ${IA_LOCAL.modelo} ${ms} ms`)
			return { texto, modelo: IA_LOCAL.modelo, ms, respaldo: false }
		} catch (err) {
			log(`[ia-local] ${tarea} local falló (${err?.message ?? err}) → respaldo`)
		}
	}

	if (!IA_LOCAL.anthropicKey && plantilla) {
		return { texto: plantilla(), modelo: 'plantilla-demo', ms: Date.now() - arranque, respaldo: true }
	}
	const texto = await pideAHaiku(peticion)
	const ms = Date.now() - arranque
	log(`[ia-local] ${tarea} ${IA_LOCAL.modeloRespaldo} ${ms} ms (respaldo)`)
	return { texto, modelo: IA_LOCAL.modeloRespaldo, ms, respaldo: true }
}
