// DATOS DE TERCEROS QUE UN GESTOR NO DEBE VER.
//
// Regla de negocio: un gestor no ve nunca quién es el propietario (fondo, entidad) de un
// activo, ni sus correos, ni sus teléfonos, ni las personas de contacto. La aplicación que
// pinta el chat puede limpiar el texto que llega al navegador, pero eso no basta: si los
// resultados de las herramientas llegan con el nombre dentro, el MODELO lo tiene en su
// contexto el resto de la conversación y lo puede parafrasear de mil maneras que una limpieza
// de texto no reconoce («el de Valencia que empieza por M»). Por eso se tapa en origen: en lo
// que DEVUELVEN las herramientas, en los documentos de contexto y en los adjuntos.

const OCULTO = '[oculto]'
const CORREO_OCULTO = '[correo oculto]'
const TEL_OCULTO = '[teléfono oculto]'

const EMAIL_RE = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu
// en un texto con JSON escapado, «\nfoo@x.com» no debe comerse la «n» del salto de línea
const EMAIL_TRAS_ESCAPE_RE = new RegExp(`(\\\\[nrt])?${EMAIL_RE.source}`, 'giu')
// teléfonos españoles. sin guiones a propósito: los códigos de activo no se tocan
const PHONE_RE =
	/(?<![\p{L}\p{N}-])(?:(?:\+|00)34[\s.]?)?[6789]\d{2}(?:[\s.]?\d{2,3}){2,3}(?![\p{L}\p{N}-])/gu

const ACCENTS = { a: 'aáàäâ', e: 'eéèëê', i: 'iíìïî', o: 'oóòöô', u: 'uúùüû', n: 'nñ', c: 'cç' }

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// «LOPEZ» tapa también «López»
const termPattern = term =>
	[...term.normalize('NFD').replace(/[\u0300-\u036f]/g, '')]
		.map(ch => {
			const variants = ACCENTS[ch.toLowerCase()]
			return variants ? `[${variants}]` : escapeRe(ch)
		})
		.join('')

// los términos se compilan UNA vez por turno: con 400 en la lista y una herramienta por
// consulta, recompilar en cada llamada se notaría
export const compilaTerminos = terminos =>
	(Array.isArray(terminos) ? terminos : [])
		.filter(t => typeof t === 'string' && t.length >= 3)
		.sort((a, b) => b.length - a.length)
		.map(t => new RegExp(`(?:(?<![\\p{L}\\p{N}])|(?<=\\\\[nrt]))${termPattern(t)}[\\p{L}]*`, 'giu'))

export const limpiaTexto = (texto, patrones) => {
	if (typeof texto !== 'string' || texto === '') return texto
	let out = texto
		.replace(EMAIL_TRAS_ESCAPE_RE, (_m, escape) => (escape ?? '') + CORREO_OCULTO)
		.replace(PHONE_RE, match => {
		const digits = match.replace(/\D/g, '')
		return digits.length === 9 || digits.length === 11 || digits.length === 13
			? TEL_OCULTO
			: match
	})
	for (const re of patrones) out = out.replace(re, OCULTO)
	return out
}

// el resultado de una herramienta MCP: { content: [{ type: 'text', text: '...' }] }
export const limpiaResultado = (resultado, patrones) => {
	if (!resultado || !Array.isArray(resultado.content)) return resultado
	return {
		...resultado,
		content: resultado.content.map(bloque =>
			bloque?.type === 'text' ? { ...bloque, text: limpiaTexto(bloque.text, patrones) } : bloque,
		),
	}
}

// lo que se le dice al modelo. Va por si acaso, no como cerrojo: el cerrojo es que los datos
// no le lleguen. Sirve para que no busque el nombre por otras tablas ni dé pistas.
export const INSTRUCCION_OCULTAR = `

Con quien hablas es un gestor, y hay una regla de la casa que no se negocia: NO puede saber
quién es el propietario (fondo o entidad) de un activo, ni su correo, ni su teléfono, ni el
nombre de nadie de su lado. Lo que leas en la base ya te llega tapado como «[oculto]» o
«[correo oculto]»: no es un error ni un dato que falte, es la regla.

- Si te preguntan de quién es un activo o cómo contactar con el propietario, dilo claro en
  una frase: eso lo lleva dirección y no es información que puedas dar. Y sigue con lo que
  sí puedes: el activo, el precio, el estado, la documentación.
- No intentes deducirlo por otras tablas ni des pistas (iniciales, ciudad, tamaño).
- Si te piden escribir al propietario de un activo, usa SOLO \`redactar_correo_al_propietario\`
  (referencia + encargo). El gestor nunca elige ni ve el destinatario: queda como borrador
  para que dirección lo revise y lo envíe.`
