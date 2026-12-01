// Motor Claude: Claude Code (Agent SDK) con las herramientas de Faro como servidores MCP en
// proceso. Cada turno se reanuda sobre la sesión anterior, así que el agente conserva el
// contexto igual que en una terminal.
import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk'

import { MODEL, SESSION_TTL_MS, WORKSPACE } from '../config.mjs'
import { comoMcp } from '../herramientas/base.mjs'
import { HERRAMIENTAS_PROHIBIDAS, herramientasBuiltin } from '../permisos.mjs'

// nuestro sessionId -> sessionId interno del SDK, para reanudar
const sessions = new Map()
const recuerda = (nuestro, suyo, aviso) => {
	aviso?.(suyo)
	const ahora = Date.now()
	for (const [k, s] of sessions) if (ahora - s.updatedAt > SESSION_TTL_MS) sessions.delete(k)
	sessions.set(nuestro, { sdkSessionId: suyo, updatedAt: ahora })
}

/** un grupo de herramientas de Faro -> servidor MCP del Agent SDK */
export const servidorMcp = g =>
	createSdkMcpServer({
		name: g.nombre,
		version: '1.0.0',
		instructions: g.instrucciones,
		tools: g.herramientas.map(h =>
			tool(h.nombre, h.descripcion, h.entrada, async args => g.limpia(comoMcp(await h.ejecutar(args))), {
				annotations: { readOnlyHint: h.soloLectura, destructiveHint: false },
			}),
		),
	})

export const ejecutar = async ({ sessionId, sdkSessionId, onSdkSession, prompt, mode, perfil, grupos, tapa, systemAppend, signal, emit }) => {
	const previa = sessions.get(sessionId) ?? (sdkSessionId ? { sdkSessionId } : undefined)
	const controller = new AbortController()
	if (signal) {
		if (signal.aborted) controller.abort()
		else signal.addEventListener('abort', () => controller.abort(), { once: true })
	}

	const options = {
		model: MODEL,
		cwd: WORKSPACE,
		systemPrompt: { type: 'preset', preset: 'claude_code', append: systemAppend },
		// nada de ajustes del disco: el comportamiento no debe cambiar porque alguien deje un
		// CLAUDE.md o un settings.json suelto en el servidor
		settingSources: [],
		permissionMode: 'bypassPermissions',
		// bypassPermissions ignora `allowedTools`: lo que no se lista en `tools` se quita de verdad
		tools: herramientasBuiltin({ mode, perfil }),
		disallowedTools: HERRAMIENTAS_PROHIBIDAS,
		allowedTools: [...herramientasBuiltin({ mode, perfil }), ...grupos.map(g => `mcp__${g.nombre}`)],
		abortController: controller,
		mcpServers: Object.fromEntries(grupos.map(g => [g.nombre, servidorMcp(g)])),
		includePartialMessages: true,
		maxTurns: 40,
		...(previa?.sdkSessionId && { resume: previa.sdkSessionId }),
	}

	// Los DELTAS no se tapan aquí a propósito: un nombre puede partirse entre dos deltas y
	// taparlos de uno en uno no lo vería. Lo que importa es que el modelo no lea el dato, y eso
	// ya lo garantizan las herramientas (limpia) y el prompt (tapa) antes de llegar aquí.
	const emitidos = new Set()
	let ultimoId = null

	for await (const msg of query({ prompt, options })) {
		if (msg.type === 'system' && msg.session_id) {
			recuerda(sessionId, msg.session_id, onSdkSession)
			continue
		}
		if (msg.type === 'stream_event') {
			const ev = msg.event
			if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
				if (ultimoId) emitidos.add(ultimoId)
				emit('text', { text: ev.delta.text })
			} else if (ev?.type === 'message_start') {
				ultimoId = ev.message?.id ?? null
			}
			continue
		}
		if (msg.type === 'assistant') {
			const id = msg.message?.id
			const bloques = msg.message?.content ?? []
			// aviso de que está trabajando: la interfaz lo enseña como «consultando...»
			const uso = bloques.find(b => b.type === 'tool_use')
			if (uso) emit('status', { tool: uso.name })
			// respaldo: si los deltas no llegaron, se vuelca el texto completo
			if (id && !emitidos.has(id)) {
				for (const b of bloques) if (b.type === 'text' && b.text) emit('text', { text: tapa(b.text) })
			}
			continue
		}
		if (msg.type === 'result') {
			if (msg.session_id) recuerda(sessionId, msg.session_id, onSdkSession)
			if (msg.is_error) emit('text', { text: '\n\nMe he quedado atascado con esta petición. ¿La reformulamos?' })
			break
		}
	}
}
