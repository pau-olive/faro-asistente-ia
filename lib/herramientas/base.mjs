// Herramientas independientes del motor.
//
// Cada herramienta se define UNA vez (nombre, descripción, esquema zod y función). El motor
// Claude las envuelve en un servidor MCP en proceso del Agent SDK; el motor demo las llama
// directamente. Así la demo sin claves ejercita exactamente el mismo código de acceso a datos,
// permisos y ocultación que el asistente de verdad.

export const herramienta = (nombre, descripcion, entrada, ejecutar, { soloLectura = true } = {}) => ({
	nombre,
	descripcion,
	entrada,
	ejecutar,
	soloLectura,
})

/**
 * Un grupo de herramientas con nombre (será un servidor MCP). `limpia` se aplica a TODO lo que
 * devuelve cualquiera de ellas: es un único sitio, así que no hay forma de añadir una
 * herramienta nueva y olvidarse de tapar los datos de terceros.
 */
export const grupo = ({ nombre, instrucciones, herramientas, limpia = r => r }) => ({ nombre, instrucciones, herramientas, limpia })

export const comoMcp = valor => ({ content: [{ type: 'text', text: JSON.stringify(valor) }] })

/** ejecuta una herramienta de un grupo y devuelve el resultado ya limpio, como objeto */
export const llamar = async (g, nombre, args = {}) => {
	const h = g.herramientas.find(x => x.nombre === nombre)
	if (!h) throw new Error(`herramienta desconocida: ${g.nombre}.${nombre}`)
	const parsed = h.entrada ? (await import('zod')).z.object(h.entrada).parse(args) : args
	const limpio = g.limpia(comoMcp(await h.ejecutar(parsed)))
	return JSON.parse(limpio.content[0].text)
}
