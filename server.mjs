// Servidor de Faro. HTTP de Node sin framework: sirve la interfaz de demostración (public/) y
// la API que usaría la aplicación web en la que va integrado el asistente.
//
//   POST /api/chat          -> SSE: session | queued | started | status | text | stopped | error
//   POST /api/conversacion  -> JSON: la conversación guardada en el servidor (ultima | cargar | detener)
//   POST /api/filtro        -> JSON {ids, explicacion, sql, rag}: filtro inteligente de Activos
//   POST /api/activos       -> JSON: filas de activos (para pintar el resultado del filtro)
//   POST /api/redaccion     -> JSON {texto, modelo, ms, respaldo}: texto corto con la IA local
//   POST /api/contexto      -> JSON: documentos de contexto del usuario (add | remove | list)
//   POST /api/confirmar     -> JSON: la persona confirma un correo o una tarea propuestos
//   GET  /api/fichero/:usuario/:nombre?token=  -> descarga de un fichero generado (Excel)
//   GET  /api/estado, /api/demo/usuarios, /health
import { createReadStream, appendFileSync, statSync, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

import { DATA_DIR, FARO_SECRET, HOST, PORT, RAIZ_PROYECTO } from './lib/config.mjs'
import { NOMBRE_ORIGEN, consultarTabla, usuariosDemo, verificarUsuario } from './lib/datos/index.mjs'
import { NOMBRE_MOTOR, runTurn } from './lib/agent.mjs'
import { contextDocsFor, handleContext } from './lib/context.mjs'
import { buscarActivos } from './lib/filtro.mjs'
import { resuelveSalida } from './lib/herramientas/ficheros.mjs'
import { localOcupada, redacta } from './lib/ia-local.mjs'
import { abre, anade, carga, detiene, estaOcupada, guardaYa, idSeguro, planifica, tocado, ultima, vista } from './lib/conversaciones.mjs'

const log = (...args) => console.log(new Date().toISOString(), ...args)
const PUBLIC = resolve(RAIZ_PROYECTO, 'public')

// turnos en marcha: /health los expone para no reiniciar el servicio en mitad de una respuesta
let active = 0

const readJson = req =>
	new Promise((resolve, reject) => {
		let raw = ''
		req.on('data', chunk => {
			raw += chunk
			// 20 MB: la interfaz deja adjuntar hasta 15 MB en base64
			if (raw.length > 20_000_000) reject(new Error('payload demasiado grande'))
		})
		req.on('end', () => {
			try {
				resolve(raw ? JSON.parse(raw) : {})
			} catch {
				reject(new Error('json inválido'))
			}
		})
		req.on('error', reject)
	})

const json = (res, status, body) => {
	res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
	res.end(JSON.stringify(body))
}

const abreSse = res => {
	res.writeHead(200, {
		'content-type': 'text/event-stream; charset=utf-8',
		'cache-control': 'no-cache, no-transform',
		connection: 'keep-alive',
		'x-accel-buffering': 'no',
	})
	const gone = () => res.writableEnded || res.destroyed
	// el modelo puede tardar; sin esto algún proxy corta la conexión por inactividad
	const heartbeat = setInterval(() => {
		if (!gone()) res.write(': ping\n\n')
	}, 15_000)
	res.on('close', () => clearInterval(heartbeat))
	return {
		emit: (event, data) => {
			if (!gone()) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
		},
		cierra: () => {
			clearInterval(heartbeat)
			if (!res.writableEnded) res.end()
		},
	}
}

// LA CONVERSACIÓN VIVE EN EL SERVIDOR: el turno NO depende de la conexión del navegador. Cada
// mensaje se guarda al recibirlo, la respuesta se guarda según se genera y lo que llega
// mientras el asistente responde espera en la cola de la conversación.
// `encolar: true` = solo dejar el mensaje en la cola y contestar JSON (sin SSE).
const handleChat = async (payload, user, res) => {
	const { message, sessionId, locale, attachment, pantalla, encolar, mode } = payload
	const id = idSeguro(sessionId) ? sessionId : randomUUID()
	const conv = abre(user.id, id)
	const ocupado = estaOcupada(user.id, id)
	const textoPlano = typeof message === 'string' ? message.slice(0, 20_000) : ''
	const marcaAdjunto = attachment?.name ? `${textoPlano ? '\n' : ''}[adjunto] ${String(attachment.name).slice(0, 120)}` : ''
	const msgUser = anade(conv, { role: 'user', text: textoPlano + marcaAdjunto, estado: ocupado ? 'cola' : 'enviado' })
	guardaYa(conv)

	let salida = null
	if (encolar === true) {
		json(res, 200, { ok: true, sessionId: id, enCola: ocupado, mensajeId: msgUser.id })
	} else {
		salida = abreSse(res)
		salida.emit('session', { sessionId: id })
		if (ocupado) salida.emit('queued', { mensajeId: msgUser.id })
	}

	planifica(user.id, id, {
		ejecuta: async signal => {
			const emite = (event, data) => salida?.emit(event, data)
			msgUser.estado = 'enviado'
			const bot = anade(conv, { role: 'assistant', text: '', estado: 'generando' })
			guardaYa(conv)
			emite('started', { mensajeId: bot.id })
			active++
			try {
				await runTurn({
					sessionId: id,
					message: textoPlano,
					attachment,
					mode: mode === 'explainer' ? 'explainer' : 'assistant',
					user,
					locale: locale === 'en' ? 'en' : 'es',
					contextDocs: contextDocsFor(user.id),
					pantalla,
					terminosDesdeApp: payload?.terminosOcultos,
					sdkSessionId: conv.sdkSessionId ?? undefined,
					onSdkSession: sdk => {
						conv.sdkSessionId = sdk
					},
					signal,
					emit: (event, data) => {
						if (event === 'text' && typeof data?.text === 'string') {
							bot.text += data.text
							tocado(conv)
						}
						if (event === 'status') bot.herramientas = [...(bot.herramientas ?? []), data.tool]
						emite(event, data)
					},
				})
				bot.estado = signal.aborted ? 'detenido' : 'hecho'
				if (signal.aborted) emite('stopped', {})
			} catch (err) {
				if (signal.aborted) {
					bot.estado = 'detenido'
					emite('stopped', {})
				} else {
					log('[chat] error', err?.message ?? err)
					bot.estado = 'error'
					emite('error', { message: 'assistant_failed' })
				}
			} finally {
				active--
				guardaYa(conv)
				salida?.cierra()
			}
		},
	})
}

const TIPOS = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.ico': 'image/x-icon',
	'.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

const sirveEstatico = (res, ruta) => {
	const abs = resolve(PUBLIC, normalize(ruta).replace(/^[/\\]+/, ''))
	if (!abs.startsWith(PUBLIC) || !existsSync(abs) || !statSync(abs).isFile()) return json(res, 404, { error: 'not_found' })
	res.writeHead(200, { 'content-type': TIPOS[extname(abs)] ?? 'application/octet-stream' })
	createReadStream(abs).pipe(res)
}

// envuelve un manejador async con su propio control de errores
const ruta = (nombre, fn) => (req, res) =>
	void fn(req, res).catch(err => {
		log(`[${nombre}] error`, err?.message ?? err)
		if (!res.headersSent) json(res, 400, { error: 'bad_request' })
		else res.end()
	})

// todo lo que no es público necesita un usuario verificado POR EL ORIGEN DE DATOS (token),
// nunca lo que el navegador diga de sí mismo en el cuerpo
const conUsuario = async (body, res) => {
	const user = await verificarUsuario(body?.userToken)
	if (!user) {
		json(res, 401, { error: 'unauthorized' })
		return null
	}
	return { ...user, token: body.userToken }
}

const RUTAS = {
	'/api/chat': ruta('chat', async (req, res) => {
		const body = await readJson(req)
		const user = await conUsuario(body, res)
		if (user) await handleChat(body, user, res)
	}),

	'/api/conversacion': ruta('conversacion', async (req, res) => {
		const body = await readJson(req)
		const user = await conUsuario(body, res)
		if (!user) return
		if (body.accion === 'detener') return json(res, 200, { ok: detiene(user.id, String(body.id ?? '')) })
		const conv = body.accion === 'ultima' ? ultima(user.id) : carga(user.id, String(body.id ?? ''))
		json(res, 200, { conversacion: conv ? vista(conv) : null })
	}),

	'/api/filtro': ruta('filtro', async (req, res) => {
		const body = await readJson(req)
		const texto = typeof body?.texto === 'string' ? body.texto.trim().slice(0, 600) : ''
		if (texto.length < 2) return json(res, 400, { error: 'empty' })
		const user = await conUsuario(body, res)
		if (!user) return
		active++
		try {
			const r = await buscarActivos({ texto, user })
			if (!r) return json(res, 502, { error: 'no_result' })
			json(res, 200, r)
		} finally {
			active--
		}
	}),

	'/api/activos': ruta('activos', async (req, res) => {
		const body = await readJson(req)
		const user = await conUsuario(body, res)
		if (!user) return
		const ids = Array.isArray(body.ids) ? body.ids.slice(0, 500) : null
		const r = await consultarTabla(user, {
			tabla: 'activos',
			columnas: ['id', 'referencia', 'categoria', 'tipo', 'municipio', 'provincia', 'precio', 'valor_mercado', 'superficie', 'estado', 'ocupacion', 'fotos', 'creado_en'],
			filtros: ids ? [{ columna: 'id', operador: 'in', valor: ids }] : [],
			orden: { columna: 'creado_en', descendente: true },
			limite: 500,
		})
		if (r.error) return json(res, 400, r)
		// respeta el orden que ha decidido el filtro
		const filas = ids ? ids.map(id => r.filas.find(f => f.id === id)).filter(Boolean) : r.filas
		json(res, 200, { filas })
	}),

	// UNA petición a la vez contra la IA local: el semáforo vive en lib/ia-local.mjs, y es lo que
	// hace que centralizarlo aquí tenga sentido en vez de que cada proceso llame al modelo
	'/api/redaccion': ruta('redaccion', async (req, res) => {
		const body = await readJson(req)
		if (!(await conUsuario(body, res))) return
		const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : ''
		if (prompt === '') return json(res, 400, { error: 'empty_prompt' })
		active++
		try {
			json(
				res,
				200,
				await redacta({
					tarea: typeof body.tarea === 'string' ? body.tarea.slice(0, 40) : 'redaccion',
					sistema: typeof body.sistema === 'string' ? body.sistema.slice(0, 8_000) : '',
					prompt: prompt.slice(0, 20_000),
					maxTokens: Number(body.maxTokens) > 0 ? Math.min(Number(body.maxTokens), 2_000) : 700,
					plantilla: () => `(modo demo, sin modelo) ${prompt.slice(0, 200)}`,
				}),
			)
		} finally {
			active--
		}
	}),

	'/api/contexto': ruta('contexto', async (req, res) => {
		const body = await readJson(req)
		const user = await conUsuario(body, res)
		if (user) json(res, 200, handleContext({ ...body, userId: user.id }))
	}),

	// lo propuesto por el asistente (correo, tarea) solo existe cuando la persona lo confirma.
	// En esta versión de demo se registra en data/confirmaciones.jsonl; integrado en una
	// aplicación, aquí se envía el correo desde el buzón permitido o se crea la tarea.
	'/api/confirmar': ruta('confirmar', async (req, res) => {
		const body = await readJson(req)
		const user = await conUsuario(body, res)
		if (!user) return
		const tipo = body.tipo === 'correo' ? 'correo' : body.tipo === 'tarea' ? 'tarea' : null
		if (!tipo) return json(res, 400, { error: 'tipo' })
		appendFileSync(join(DATA_DIR, 'confirmaciones.jsonl'), `${JSON.stringify({ tipo, usuario: user.id, datos: body.datos, at: new Date().toISOString() })}\n`)
		json(res, 200, { ok: true, simulado: true })
	}),
}

const server = createServer((req, res) => {
	const url = new URL(req.url, `http://${req.headers.host}`)

	if (req.method === 'GET' && url.pathname === '/health') {
		return json(res, 200, { ok: true, active, localOcupada: localOcupada() })
	}
	if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
		return sirveEstatico(res, url.pathname === '/' ? 'index.html' : url.pathname)
	}

	// detrás de una aplicación: solo ella conoce el secreto compartido
	if (FARO_SECRET && req.headers['x-faro-secret'] !== FARO_SECRET) return json(res, 401, { error: 'unauthorized' })

	if (req.method === 'GET' && url.pathname === '/api/estado') {
		return json(res, 200, { motor: NOMBRE_MOTOR, datos: NOMBRE_ORIGEN })
	}
	if (req.method === 'GET' && url.pathname === '/api/demo/usuarios') {
		return json(res, 200, { usuarios: usuariosDemo() })
	}
	if (req.method === 'GET' && url.pathname.startsWith('/api/fichero/')) {
		return void (async () => {
			const [, , , userId, nombre] = url.pathname.split('/')
			const user = await verificarUsuario(url.searchParams.get('token'))
			if (!user || user.id !== userId) return json(res, 403, { error: 'forbidden' })
			const abs = resuelveSalida(userId, decodeURIComponent(nombre ?? ''))
			if (!abs) return json(res, 404, { error: 'not_found' })
			res.writeHead(200, {
				'content-type': TIPOS[extname(abs)] ?? 'application/octet-stream',
				'content-length': statSync(abs).size,
				'content-disposition': `attachment; filename="${abs.split('/').pop()}"`,
			})
			createReadStream(abs).pipe(res)
		})().catch(() => json(res, 400, { error: 'bad_request' }))
	}

	if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' })
	const handler = RUTAS[url.pathname]
	if (handler) return handler(req, res)
	return json(res, 404, { error: 'not_found' })
})

server.listen(PORT, HOST, () => log(`[faro] http://${HOST}:${PORT}  motor=${NOMBRE_MOTOR} datos=${NOMBRE_ORIGEN}`))
