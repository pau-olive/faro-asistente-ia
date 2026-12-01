// Las herramientas con las que el asistente prepara un BORRADOR de correo.
//
// No envían nada. Devuelven asunto y cuerpo ya redactados (por la IA local, con Haiku de
// respaldo) para que el agente los pinte en el chat dentro de un bloque ```correo```. El envío
// lo decide la persona con un botón, y lo hace la aplicación, que es la que sabe desde qué
// buzón puede escribir cada uno.
import { z } from 'zod'

import { EMPRESA } from '../config.mjs'
import { redacta } from '../ia-local.mjs'
import { grupo, herramienta } from './base.mjs'

const SISTEMA = `Redactas correos de trabajo en castellano para ${EMPRESA}, una empresa de inversión inmobiliaria.

Reglas de estilo, sin excepciones:
- Tono profesional y directo. Nada de florituras ni de «esperamos que se encuentre bien».
- Frases completas. Entre 3 y 8 líneas de cuerpo, salvo que te pidan otra cosa.
- No te inventes NINGÚN dato: usa solo los que te dan. Si falta algo, no lo rellenes.
- Nunca pongas cifras de comisión ni porcentajes de honorarios.
- No prometas plazos ni condiciones que no te hayan dado.

Devuelves SOLO un objeto JSON con dos claves, sin texto alrededor y sin vallas de código:
{"asunto": "...", "cuerpo": "..."}`

// el gestor no ve ni elige al propietario: esta herramienta NO tiene parámetro de destinatario.
// La aplicación resuelve a quién va (propietario del activo) y lo deja como borrador para que
// dirección lo revise. El modelo no conoce el nombre ni la dirección: no los puede filtrar.
const SISTEMA_PROPIETARIO = `${SISTEMA}

Este correo va al equipo de gestión de la entidad propietaria de un inmueble. No sabes cómo se
llama la entidad ni quién lo atiende, y NO lo inventes ni lo menciones. Saluda con «Buenos días,»
sin nombre de persona ni de empresa. Habla del inmueble por su referencia y por los datos que te
dan. Firma con el nombre que te den.`

/** saca el JSON de la respuesta aunque el modelo lo envuelva en una valla de código */
export const extraeJson = texto => {
	const limpio = String(texto).replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
	const desde = limpio.indexOf('{')
	const hasta = limpio.lastIndexOf('}')
	if (desde === -1 || hasta <= desde) return null
	try {
		return JSON.parse(limpio.slice(desde, hasta + 1))
	} catch {
		return null
	}
}

// sin ningún modelo disponible (modo demo) el borrador sale de esta plantilla
const plantilla = ({ asunto, encargo, datos, firma, referencia }) => () =>
	JSON.stringify({
		asunto: asunto ?? (referencia ? `Consulta sobre el activo ${referencia}` : 'Información solicitada'),
		cuerpo: [
			'Buenos días,',
			'',
			`${encargo.charAt(0).toUpperCase()}${encargo.slice(1).replace(/\.?$/, '.')}`,
			datos ? `\nDatos de referencia: ${datos}.` : null,
			'',
			'Quedo a la espera de su respuesta.',
			'',
			'Un saludo,',
			firma ?? EMPRESA,
		]
			.filter(l => l !== null)
			.join('\n'),
	})

const redactar = async ({ tarea, sistema, lineas, plantillaArgs }) => {
	try {
		const r = await redacta({ tarea, sistema, prompt: lineas.filter(Boolean).join('\n'), maxTokens: 800, plantilla: plantilla(plantillaArgs) })
		const json = extraeJson(r.texto)
		if (!json || typeof json.cuerpo !== 'string') return { error: 'El redactor no ha devuelto un JSON válido. Escribe tú el borrador.' }
		return { json, modelo: r.modelo, ms: r.ms }
	} catch (err) {
		return { error: `No se ha podido redactar (${err?.message ?? err}). Escribe tú el borrador y pinta el bloque igualmente.` }
	}
}

const herramientaAlPropietario = () =>
	herramienta(
		'redactar_correo_al_propietario',
		'Redacta el BORRADOR de un correo al propietario de un activo SIN conocer ni poner destinatario. No envía nada: queda como borrador para que dirección lo revise. Úsala cuando un gestor pida escribir al propietario de un activo.',
		{
			activo: z.string().describe('Referencia del activo, tal cual (por ejemplo REO-120-045).'),
			encargo: z.string().describe('Qué hay que preguntar o decir, en una o dos frases.'),
			asunto: z.string().optional(),
			datos: z.string().optional(),
			firma: z.string().optional().describe('Nombre del gestor que está en el chat.'),
		},
		async ({ activo, encargo, asunto, datos, firma }) => {
			const ref = activo.trim()
			if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,59}$/.test(ref)) return { error: 'La referencia del activo no es válida.' }
			const r = await redactar({
				tarea: 'borrador-correo-propietario',
				sistema: SISTEMA_PROPIETARIO,
				lineas: [`Activo (referencia): ${ref}`, asunto && `Asunto: ${asunto}`, `Encargo: ${encargo}`, datos && `Datos: ${datos}`, firma && `Firma: ${firma}`],
				plantillaArgs: { asunto, encargo, datos, firma, referencia: ref },
			})
			if (r.error) return r
			return {
				propietario_activo: ref,
				asunto: r.json.asunto || asunto || `Consulta sobre el activo ${ref}`,
				cuerpo: r.json.cuerpo,
				redactado_por: r.modelo,
				aviso: 'Es un BORRADOR sin destinatario. No se ha enviado nada: pinta el bloque ```correo``` con "propietario_activo", sin "para".',
			}
		},
	)

export const grupoCorreo = ({ alPropietario = false } = {}) =>
	grupo({
		nombre: 'faro-correo',
		instrucciones: 'Redacta borradores de correo. NUNCA envía: devuelve el texto para que la persona lo confirme.',
		herramientas: [
			...(alPropietario ? [herramientaAlPropietario()] : []),
			herramienta(
				'redactar_correo',
				'Redacta el BORRADOR de un correo (asunto y cuerpo). No envía nada. Úsala siempre que el usuario pida escribir o mandar un correo, y pinta el resultado en un bloque ```correo```.',
				{
					para: z.string().describe('Dirección o nombre del destinatario.'),
					asunto: z.string().optional(),
					encargo: z.string().describe('Qué hay que decir, en una o dos frases, con los datos reales que ya tengas.'),
					datos: z.string().optional().describe('Datos sueltos que deben aparecer tal cual (cifras, referencias, fechas).'),
					firma: z.string().optional().describe('Con qué nombre se firma (el del usuario del chat).'),
				},
				async ({ para, asunto, encargo, datos, firma }) => {
					const r = await redactar({
						tarea: 'borrador-correo',
						sistema: SISTEMA,
						lineas: [`Destinatario: ${para}`, asunto && `Asunto: ${asunto}`, `Encargo: ${encargo}`, datos && `Datos: ${datos}`, firma && `Firma: ${firma}`],
						plantillaArgs: { asunto, encargo, datos, firma },
					})
					if (r.error) return r
					return {
						para,
						asunto: r.json.asunto || asunto || '',
						cuerpo: r.json.cuerpo,
						redactado_por: r.modelo,
						aviso: 'Esto es un BORRADOR. No se ha enviado nada: pinta el bloque ```correo``` y que la persona lo confirme.',
					}
				},
			),
		],
	})
