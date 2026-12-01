// El turno del asistente: prepara contexto, permisos, ocultación y herramientas, y se lo pasa
// al motor (Claude Agent SDK o el motor demo). Lo que sale va por `emit(evento, datos)` al SSE.
import { MOTOR, WORKSPACE } from './config.mjs'
import { terminosOcultos } from './datos/index.mjs'
import { grupoCorreo } from './herramientas/correo.mjs'
import { grupoDb } from './herramientas/db.mjs'
import { grupoDocumentacion } from './herramientas/documentacion.mjs'
import { grupoFicheros } from './herramientas/ficheros.mjs'
import { GLOSARIO_NEGOCIO, grupoNegocio } from './herramientas/negocio.mjs'
import { INSTRUCCION_OCULTAR, compilaTerminos, limpiaResultado, limpiaTexto } from './ocultar.mjs'
import { perfilDe, reglasDePermisos } from './permisos.mjs'

const motor = MOTOR === 'claude' ? await import('./motor/claude.mjs') : await import('./motor/demo.mjs')
export const NOMBRE_MOTOR = MOTOR === 'claude' ? 'claude' : 'demo'

// Lo que el usuario tiene delante (ruta y ficha abierta), tal como lo manda la aplicación.
// Solo texto: los datos los lee el agente de la base con los permisos del propio usuario.
const limpio = (valor, max) => (typeof valor === 'string' ? valor.replace(/[`\n\r]/g, ' ').slice(0, max) : '')

export const textoDePantalla = pantalla => {
	if (!pantalla || typeof pantalla !== 'object') return ''
	const ruta = limpio(pantalla.ruta, 200)
	const ficha = pantalla.ficha && typeof pantalla.ficha === 'object' ? pantalla.ficha : null
	if (!ruta && !ficha) return ''
	const lineas = []
	if (ruta) lineas.push(`Pantalla abierta: ${ruta}`)
	if (ficha) {
		const tipo = ficha.tipo === 'cliente' ? 'cliente' : 'activo'
		const id = limpio(ficha.id, 64)
		const detalle = limpio(ficha.detalle, 200)
		lineas.push(`Ficha de ${tipo} abierta: ${limpio(ficha.titulo, 160)}${id ? ` (id ${id})` : ''}${detalle ? ` - ${detalle}` : ''}`)
	}
	return `--- Lo que el usuario está viendo ahora mismo ---\n${lineas.join('\n')}`
}

export const systemPromptFor = ({ mode, user, locale, pantalla, ocultar, perfil }) => {
	const hoy = new Date().toISOString().slice(0, 10)
	const buzon = limpio(user?.buzon, 120)
	const quien = `Hablas con ${user?.name || 'un usuario'}${user?.role ? ` (rol: ${user.role})` : ''}. Fecha de hoy: ${hoy}. Responde en ${locale === 'en' ? 'inglés' : 'español'}.`
	const estilo = `Sobre cómo respondes:
Ve al grano. La primera frase responde la pregunta; el detalle va después si hace falta. La forma de acortar es elegir qué incluyes, no comprimir la redacción en fragmentos o abreviaturas. Escribe frases completas. Tablas solo para datos cortos y enumerables.

Estás en un chat dentro de una web, no en una terminal: no narres lo que vas a hacer paso a paso ni describas las herramientas que usas.

No inventes datos nunca. Si no puedes averiguar algo, dilo claramente.`

	if (mode === 'explainer') {
		return `Eres Faro, el asistente de una empresa de inversión inmobiliaria.

${quien}

${estilo}

En esta conversación NO tienes acceso a la base de datos. Eres un asistente explicativo: aclaras conceptos del sector (qué es un NPL, una nota simple, una subasta, la rentabilidad de un activo...) y cómo funciona la plataforma. Si piden datos concretos de su cuenta, explica dónde encontrarlos.`
	}

	// con una ficha delante: contesta sobre ESE activo o cliente, y lo que propone se queda en
	// propuesta hasta que la persona lo confirme. Nunca sale nada hacia el cliente.
	const contexto = textoDePantalla(pantalla)
	const reglasFicha = contexto
		? `

${contexto}

Cuando pregunten por «este activo» o «este cliente», se refieren a lo que tienen abierto, que es lo de arriba. Lee sus datos de la base (por el id si lo tienes) y responde con ellos. No preguntes de quién se trata.

Si lo que toca es una recomendación, da como mucho tres pasos concretos y numerados y TERMINA con la pregunta «¿Te parece?» exactamente así. La interfaz pone los botones «Sí, prepáralo» y «Cambiar algo».

Cuando contesten «Sí, prepáralo», propón las tareas con un bloque \`\`\`action name="..."\`\`\` por tarea (JSON {"action":"createTask","args":{...}}), que la persona confirma botón a botón. NUNCA mandas nada al cliente ni lo propones: solo tareas internas.`
		: ''

	const reglasCorreo = `

Cuando te pidan escribir o mandar un correo:
1. Llama a \`redactar_correo\` de \`faro-correo\` con el destinatario y el encargo.
2. Pinta el resultado en un bloque así, con el JSON dentro y nada más:
\`\`\`correo name="Correo a <destinatario>"
{"para":"...","asunto":"...","cuerpo":"..."}
\`\`\`
3. No digas que lo has enviado: NO se ha enviado. La interfaz pone los botones «Vale, mándalo» y «Cambiar algo».
4. Sale por defecto del buzón de quien está en el chat${buzon ? ` (${buzon})` : ''}.${perfil.esAdmin ? ' Si piden un buzón común de la empresa, ponlo en el campo "desde".' : ' Solo puede salir de su buzón o del buzón común de la empresa.'}
5. Nada de cifras de comisión ni porcentajes de honorarios.`

	return `Eres Faro, el asistente interno de una empresa de inversión inmobiliaria (activos REO, NPL y CDR, clientes inversores y operaciones). Trabajas para el equipo.

${quien}

${estilo}

Tienes acceso de solo lectura a la base de datos con las herramientas de \`faro-db\`. Se ejecutan con los permisos del propio usuario: lo que devuelven ya viene filtrado por lo que puede ver, así que no añadas filtros de propiedad ni te disculpes por los permisos.

Cómo consultar:
- Antes de consultar una tabla que no hayas descrito en esta conversación, usa describe_table. No adivines nombres de columna.
- Pide solo las columnas que necesites. Para «cuántos» usa solo_contar.
- Si una consulta da error, corrígela y reintenta; no traslades el error en crudo.
- Las referencias de activo tienen la forma CATEGORIA-NNN-NNN (REO-120-045) y están en activos.referencia.
- Para «qué es» o «cómo se hace» usa \`buscar_documentacion\` y cita el documento.
- Si piden un listado para descargar, usa \`crear_excel\`.${GLOSARIO_NEGOCIO}${reglasDePermisos(perfil)}${reglasFicha}${reglasCorreo}${ocultar ? INSTRUCCION_OCULTAR : ''}`
}

/** un turno completo. `emit(evento, datos)` escribe en el SSE del navegador. */
export const runTurn = async ({
	sessionId,
	message,
	attachment,
	mode = 'assistant',
	user,
	locale = 'es',
	contextDocs,
	pantalla,
	terminosDesdeApp,
	sdkSessionId,
	onSdkSession,
	signal,
	emit,
}) => {
	const perfil = perfilDe(user)
	// un gestor no ve los datos de los propietarios. Se tapan en los TRES sitios por los que
	// pueden entrar: lo que devuelven las herramientas, los documentos de contexto y los
	// adjuntos. El modelo nunca llega a leerlos.
	const ocultar = mode !== 'explainer' && perfil.esGestor
	const patrones = ocultar ? compilaTerminos(await terminosOcultos(user, terminosDesdeApp)) : null
	const tapa = texto => (patrones === null ? texto : limpiaTexto(texto, patrones))
	const limpia = patrones === null ? r => r : r => limpiaResultado(r, patrones)

	// el usuario solo vive durante el turno; las herramientas lo leen de aquí
	let usuarioActual = mode === 'explainer' ? null : user
	const getUser = () => usuarioActual
	const grupos =
		mode === 'explainer'
			? []
			: [
					grupoDb({ getUser, perfil, limpia }),
					grupoNegocio({ getUser, limpia }),
					grupoCorreo({ alPropietario: ocultar }),
					grupoDocumentacion(),
					grupoFicheros({ getUser }),
				]

	let prompt = message ?? ''
	if (attachment?.data && typeof attachment.type === 'string') {
		if (attachment.type.startsWith('text/') || attachment.type === 'application/json') {
			const texto = Buffer.from(attachment.data, 'base64').toString('utf8').slice(0, 100_000)
			prompt = `${prompt}\n\n--- Adjunto "${attachment.name}" ---\n${tapa(texto)}`
		} else {
			// binarios: se dejan en el espacio de trabajo para que el agente los abra
			const { writeFileSync, mkdirSync } = await import('node:fs')
			mkdirSync(`${WORKSPACE}/adjuntos`, { recursive: true })
			const ruta = `${WORKSPACE}/adjuntos/${Date.now()}-${String(attachment.name ?? 'adjunto').replace(/[^\w.\-]/g, '_')}`
			writeFileSync(ruta, Buffer.from(attachment.data, 'base64'))
			prompt = `${prompt}\n\n(El usuario ha adjuntado un archivo, disponible en ${ruta})`
		}
	}
	if (contextDocs) prompt = `${prompt}\n\n--- Documentos de contexto del usuario ---\n${tapa(contextDocs)}`
	if (!prompt.trim()) return

	try {
		await motor.ejecutar({
			sessionId,
			sdkSessionId,
			onSdkSession,
			prompt,
			message: message ?? '',
			mode,
			user,
			perfil,
			pantalla,
			grupos,
			tapa,
			systemAppend: systemPromptFor({ mode, user, locale, pantalla, ocultar, perfil }),
			signal,
			emit,
		})
	} finally {
		usuarioActual = null
	}
}
