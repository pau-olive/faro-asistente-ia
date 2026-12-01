// Motor DEMO: sustituye al modelo de lenguaje por reglas de intención para poder enseñar Faro
// sin claves. No es un modelo ni lo pretende: reconoce una docena de tipos de pregunta y, lo
// importante, para responder llama a las MISMAS herramientas que usaría Claude (faro-db,
// faro-negocio, faro-correo, faro-docs, faro-ficheros). Así en la demo se ven funcionando de
// verdad los permisos por rol, la ocultación de datos de terceros, el RAG de documentación, los
// borradores de correo con confirmación y la exportación a Excel.
import { llamar } from '../herramientas/base.mjs'

const espera = ms => new Promise(r => setTimeout(r, ms))
const norm = t =>
	String(t ?? '')
		.toLowerCase()
		.normalize('NFD')
		.replace(/[̀-ͯ]/g, '')
const euros = n => (n == null ? '-' : `${Math.round(n).toLocaleString('es-ES')} €`)
const fecha = iso => (iso ? new Date(iso).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }) : '-')
const RE_REF = /\b(REO|NPL|CDR)-\d{3}-\d{3}\b/i

const TIPOS = [
	[/\b(vivienda|viviendas|piso|pisos|apartamento|apartamentos)\b/, 'Vivienda'],
	[/\b(chalet|chalets|casa|casas)\b/, 'Chalet'],
	[/\b(local|locales)\b/, 'Local'],
	[/\b(nave|naves)\b/, 'Nave'],
	[/\b(suelo|suelos|terreno|terrenos|solar|solares)\b/, 'Suelo'],
	[/\b(garaje|garajes|parking|plaza de garaje)\b/, 'Garaje'],
]

// escribe el texto poco a poco, como si llegara del modelo
const escribe = async (emit, texto, signal) => {
	for (const trozo of texto.match(/[\s\S]{1,18}/g) ?? []) {
		if (signal?.aborted) return
		emit('text', { text: trozo })
		await espera(12)
	}
}

export const ejecutar = async ({ message, user, perfil, pantalla, grupos, emit, signal }) => {
	const g = Object.fromEntries(grupos.map(x => [x.nombre, x]))
	const usa = async (grupo, herramienta, args) => {
		emit('status', { tool: `mcp__${grupo}__${herramienta}` })
		await espera(250)
		return llamar(g[grupo], herramienta, args)
	}
	const texto = await responder({ m: norm(message), original: message, user, perfil, pantalla, usa, g })
	await escribe(emit, texto, signal)
}

// --- zona: provincias y municipios que existen de verdad en la base --------------------
let zonasCache = null
const zonas = async usa => {
	if (zonasCache) return zonasCache
	const r = await usa('faro-db', 'query_table', { tabla: 'activos', columnas: ['provincia', 'municipio'], limite: 200 })
	const set = new Map()
	for (const f of r.filas ?? []) {
		set.set(norm(f.municipio), ['municipio', f.municipio])
		set.set(norm(f.provincia), ['provincia', f.provincia])
	}
	// las más largas primero: «Alcalá de Henares» antes que «Madrid»
	zonasCache = [...set.entries()].sort((a, b) => b[0].length - a[0].length)
	return zonasCache
}

const filtrosActivos = async (m, usa) => {
	const filtros = []
	const desc = []
	for (const [re, tipo] of TIPOS) {
		if (re.test(m)) {
			filtros.push({ columna: 'tipo', operador: 'eq', valor: tipo })
			desc.push(tipo.toLowerCase())
			break
		}
	}
	const cat = m.match(/\b(reo|npl|cdr)s?\b/)
	if (cat) {
		filtros.push({ columna: 'categoria', operador: 'eq', valor: cat[1].toUpperCase() })
		desc.push(cat[1].toUpperCase())
	}
	for (const [clave, [col, valor]] of await zonas(usa)) {
		if (new RegExp(`\\b${clave}\\b`).test(m)) {
			filtros.push({ columna: col, operador: 'eq', valor })
			desc.push(`en ${valor}`)
			break
		}
	}
	const max = m.match(/(?:menos de|hasta|por debajo de|maximo)\s*([\d.,]+)\s*(k|mil|€|euros)?/)
	if (max) {
		let n = Number(max[1].replace(/[.,]/g, ''))
		if (max[2] === 'k' || max[2] === 'mil') n *= 1000
		filtros.push({ columna: 'precio', operador: 'lte', valor: n })
		desc.push(`hasta ${euros(n)}`)
	}
	if (/\bdisponibles?\b/.test(m)) filtros.push({ columna: 'estado', operador: 'eq', valor: 'disponible' })
	if (/\bocupad/.test(m)) filtros.push({ columna: 'ocupacion', operador: 'eq', valor: 'ocupado' })
	if (/\blibres?\b/.test(m)) filtros.push({ columna: 'ocupacion', operador: 'eq', valor: 'libre' })
	if (/sin fotos/.test(m)) filtros.push({ columna: 'fotos', operador: 'eq', valor: 0 })
	return { filtros, desc: desc.join(' ') }
}

const tablaActivos = filas =>
	[
		'| Referencia | Tipo | Municipio | Precio | Estado |',
		'|---|---|---|---|---|',
		...filas.map(a => `| ${a.referencia} | ${a.tipo} | ${a.municipio} | ${euros(a.precio)} | ${a.estado} |`),
	].join('\n')

const fichaActivo = async (usa, filtro) => {
	const r = await usa('faro-db', 'query_table', {
		tabla: 'activos',
		columnas: ['id', 'referencia', 'categoria', 'tipo', 'direccion', 'municipio', 'provincia', 'precio', 'valor_mercado', 'superficie', 'habitaciones', 'estado', 'ocupacion', 'publicado', 'fotos', 'propietario_id'],
		filtros: [filtro],
		limite: 1,
	})
	return r.filas?.[0] ?? null
}

const responder = async ({ m, original, user, perfil, pantalla, usa }) => {
	const nombre = user?.name?.split(' ')[0] ?? ''

	// 1. contabilidad: el permiso lo decide la herramienta, no este motor
	if (/contabil|factura|movimientos|bancos?\b|ingresos|gastos/.test(m)) {
		const r = await usa('faro-db', 'query_table', { tabla: 'contabilidad_movimientos', columnas: ['fecha', 'concepto', 'importe'], limite: 200 })
		if (r.error) return 'La contabilidad no está disponible con tu perfil. Si la necesitas, pídesela a dirección.'
		const ingresos = r.filas.filter(f => f.importe > 0).reduce((s, f) => s + f.importe, 0)
		const gastos = r.filas.filter(f => f.importe < 0).reduce((s, f) => s + f.importe, 0)
		const porConcepto = {}
		for (const f of r.filas.filter(x => x.importe < 0)) porConcepto[f.concepto] = (porConcepto[f.concepto] ?? 0) - f.importe
		const [mayor] = Object.entries(porConcepto).sort((a, b) => b[1] - a[1])
		return `En los últimos 90 días hay **${r.filas.length} movimientos**: ${euros(ingresos)} de ingresos y ${euros(-gastos)} de gastos, con un resultado de **${euros(ingresos + gastos)}**.${mayor ? `\n\nEl concepto que más pesa en gastos es «${mayor[0]}» (${euros(mayor[1])}).` : ''}`
	}

	// 2. correo: siempre borrador, nunca envío
	if (/\b(correo|email|mail|escribe|redacta)\b/.test(m)) {
		const ref = original.match(RE_REF)?.[0]?.toUpperCase()
		if (perfil.esGestor && ref && /propietari|fondo|entidad/.test(m)) {
			const r = await usa('faro-correo', 'redactar_correo_al_propietario', {
				activo: ref,
				encargo: `Les escribo para confirmar si el activo ${ref} sigue disponible y a partir de qué precio estudiarían una oferta`,
				firma: user?.name,
			})
			if (r.error) return r.error
			return `He preparado el borrador para el propietario del activo ${ref}. No ves ni eliges el destinatario: al pulsar el botón queda como borrador para que dirección lo revise y lo envíe.\n\n\`\`\`correo name="Correo al propietario del activo ${ref}"\n${JSON.stringify({ propietario_activo: ref, asunto: r.asunto, cuerpo: r.cuerpo })}\n\`\`\``
		}
		const para = original.match(/\ba\s+([A-ZÁÉÍÓÚÑ][\wáéíóúñ]+(?:\s+[A-ZÁÉÍÓÚÑ][\wáéíóúñ]+)?)/)?.[1] ?? 'el cliente'
		const encargo = ref
			? `Le escribo para enviarle la información del activo ${ref} que comentamos y proponerle una visita esta semana`
			: 'Le escribo para saber si sigue interesado en invertir y proponerle una llamada esta semana'
		const datos = ref ? await fichaActivo(usa, { columna: 'referencia', operador: 'eq', valor: ref }) : null
		const r = await usa('faro-correo', 'redactar_correo', {
			para,
			asunto: ref ? `Activo ${ref}: información y visita` : 'Seguimiento de su búsqueda',
			encargo,
			datos: datos ? `${datos.tipo} en ${datos.municipio}, ${datos.superficie} m², ${euros(datos.precio)}` : undefined,
			firma: user?.name,
		})
		if (r.error) return r.error
		return `Aquí tienes el borrador. No se ha enviado nada: revísalo y pulsa «Vale, mándalo» si te encaja.\n\n\`\`\`correo name="Correo a ${para}"\n${JSON.stringify({ para, asunto: r.asunto, cuerpo: r.cuerpo, desde: user?.buzon })}\n\`\`\``
	}

	// 3. confirmación de una recomendación: solo tareas internas
	if (/^si,? preparalo/.test(m.trim())) {
		const tareas = [
			['Llamar a los clientes con interés alto en el activo', 'high'],
			['Pedir nota simple actualizada', 'medium'],
			['Revisar fotos y precio publicados', 'medium'],
		]
		return `Te dejo las tareas preparadas. Confírmalas una a una:\n\n${tareas
			.map(([t, p]) => `\`\`\`action name="${t}"\n${JSON.stringify({ action: 'createTask', args: { title: t, priority: p, assignedTo: user?.id } })}\n\`\`\``)
			.join('\n\n')}`
	}

	// 4. ¿de quién es? (propietario): la ocultación la aplica la herramienta
	const ref = original.match(RE_REF)?.[0]?.toUpperCase()
	if (/propietari|de quien es|fondo|quien lo vende|contacto del/.test(m) && (ref || pantalla?.ficha?.id)) {
		const a = await fichaActivo(usa, ref ? { columna: 'referencia', operador: 'eq', valor: ref } : { columna: 'id', operador: 'eq', valor: pantalla.ficha.id })
		if (!a) return `No encuentro el activo ${ref ?? ''}. ¿Puedes revisar la referencia?`
		const p = (await usa('faro-db', 'query_table', { tabla: 'propietarios', columnas: ['nombre', 'tipo', 'persona_contacto', 'email_contacto', 'telefono_contacto'], filtros: [{ columna: 'id', operador: 'eq', valor: a.propietario_id }] })).filas?.[0]
		if (!p || p.nombre.includes('[oculto]')) {
			return `Quién es el propietario del ${a.referencia} no es información que pueda darte con tu perfil: eso lo lleva dirección.\n\nLo que sí te puedo decir: es un ${a.tipo.toLowerCase()} ${a.categoria} en ${a.municipio}, ${euros(a.precio)}, ahora mismo **${a.estado}**. Si necesitas preguntarle algo al propietario, pídeme un correo y lo dejo como borrador para dirección.`
		}
		return `El ${a.referencia} es de **${p.nombre}** (${p.tipo}). Contacto: ${p.persona_contacto}, ${p.email_contacto}, ${p.telefono_contacto}.`
	}

	// 5. ficha de un activo (por referencia o la que está abierta en pantalla)
	if (ref || (/este activo|esta ficha|que hago con|recomienda/.test(m) && pantalla?.ficha?.id)) {
		const a = await fichaActivo(usa, ref ? { columna: 'referencia', operador: 'eq', valor: ref } : { columna: 'id', operador: 'eq', valor: pantalla.ficha.id })
		if (!a) return `No encuentro ningún activo con la referencia ${ref}. Prueba con la referencia completa (por ejemplo REO-120-045).`
		const interesados = await usa('faro-db', 'query_table', { tabla: 'cliente_activos', filtros: [{ columna: 'activo_id', operador: 'eq', valor: a.id }], solo_contar: true })
		const descuento = a.valor_mercado ? Math.round((1 - a.precio / a.valor_mercado) * 100) : null
		const lineas = [
			`**${a.referencia}**: ${a.tipo.toLowerCase()} ${a.categoria} en ${a.direccion}, ${a.municipio} (${a.provincia}).`,
			'',
			`- Precio: ${euros(a.precio)}${descuento ? ` (un ${descuento} % por debajo del valor de mercado estimado, ${euros(a.valor_mercado)})` : ''}`,
			`- Superficie: ${a.superficie} m²${a.habitaciones ? `, ${a.habitaciones} habitaciones` : ''}`,
			`- Estado: ${a.estado}; ocupación: ${a.ocupacion}`,
			`- ${a.publicado ? 'Publicado en la web' : 'No publicado'}${a.fotos ? ` con ${a.fotos} fotos` : ', sin fotos'}`,
			`- Clientes interesados${perfil.esGestor ? ' (de tu cartera)' : ''}: ${interesados.total ?? 0}`,
		]
		if (/recomienda|que hago|siguiente paso|como lo muevo/.test(m) || !ref) {
			const pasos = []
			if ((interesados.total ?? 0) > 0) pasos.push('Llamar a los clientes con interés alto y proponer visita esta semana.')
			if (!a.fotos) pasos.push('Conseguir fotos antes de seguir moviéndolo: sin fotos casi no genera contactos.')
			if (a.ocupacion !== 'libre') pasos.push('Pedir la nota simple y confirmar la situación de ocupación para responder dudas.')
			if (!a.publicado) pasos.push('Publicarlo en la web.')
			pasos.push('Revisar el precio frente a los comparables de la zona.')
			lineas.push('', 'Lo que haría:', ...pasos.slice(0, 3).map((p, i) => `${i + 1}. ${p}`), '', '¿Te parece?')
		}
		return lineas.join('\n')
	}

	// 6. cómo va el negocio
	if (/como va|que tal va|como van|resumen|novedades|captacion|semana/.test(m)) {
		const area = /cartera|activos|inmuebles/.test(m) ? 'cartera' : /operacion|cierre|venta/.test(m) ? 'operaciones' : 'clientes'
		const r = await usa('faro-negocio', 'resumen_negocio', { area })
		if (area === 'clientes') {
			const pct = Math.round((r.nuevos_ultimos_7_dias / r.objetivo_semanal) * 100)
			const tendencia = r.nuevos_ultimos_7_dias >= r.nuevos_7_dias_anteriores ? 'más' : 'menos'
			const fases = Object.entries(r.por_fase).sort((a, b) => b[1] - a[1]).map(([f, n]) => `${f.replace('_', ' ')} ${n}`).join(', ')
			return `En los últimos 7 días han entrado **${r.nuevos_ultimos_7_dias} clientes nuevos**${perfil.esGestor ? ' en tu cartera' : ''}, ${tendencia} que en la semana anterior (${r.nuevos_7_dias_anteriores}).\n\nPor fase: ${fases}.\n\n${perfil.esGestor ? `Lleváis el ${pct} % del objetivo semanal del equipo (${r.objetivo_semanal}), contando solo los tuyos.` : `Vais al ${pct} % del objetivo semanal de ${r.objetivo_semanal} clientes.`}`
		}
		if (area === 'cartera') {
			return `Esta semana han entrado **${r.activos_nuevos_ultimos_7_dias} activos** (la anterior, ${r.activos_nuevos_7_dias_anteriores}). Por estado: ${Object.entries(r.por_estado).map(([k, v]) => `${v} ${k}s`).join(', ')}. Por categoría: ${Object.entries(r.por_categoria).map(([k, v]) => `${k} ${v}`).join(', ')}.\n\nOjo: hay **${r.sin_fotos} activos sin fotos**, que son los que menos contactos generan.`
		}
		return `Operaciones en marcha por fase: ${Object.entries(r.por_fase).map(([k, v]) => `${k} ${v}`).join(', ')}. En los últimos 7 días se han abierto ${r.nuevas_ultimos_7_dias}.`
	}

	// 7. listado en Excel
	if (/excel|descarga|exporta|xlsx/.test(m)) {
		const { filtros, desc } = await filtrosActivos(m, usa)
		const r = await usa('faro-db', 'query_table', {
			tabla: 'activos',
			columnas: ['referencia', 'categoria', 'tipo', 'municipio', 'provincia', 'precio', 'superficie', 'estado'],
			filtros,
			orden: { columna: 'precio', descendente: false },
			limite: 200,
		})
		const x = await usa('faro-ficheros', 'crear_excel', {
			titulo: `activos ${desc || 'cartera'}`.trim(),
			columnas: ['referencia', 'categoria', 'tipo', 'municipio', 'provincia', 'precio', 'superficie', 'estado'],
			filas: r.filas,
		})
		return `Listo: **${x.filas} ${x.filas === 1 ? 'activo' : 'activos'}**${desc ? ` (${desc})` : ''} en el Excel [${x.fichero}](${x.enlace}), ordenados de más barato a más caro y con filtros en la cabecera.`
	}

	// 8. tareas
	if (/\btareas?\b|pendiente|que tengo/.test(m)) {
		const r = await usa('faro-db', 'query_table', {
			tabla: 'tareas',
			columnas: ['titulo', 'prioridad', 'vence', 'estado'],
			filtros: [{ columna: 'estado', operador: 'in', valor: ['pendiente', 'en_curso'] }, ...(perfil.esAdmin && /mis|tengo/.test(m) ? [{ columna: 'asignada_a', operador: 'eq', valor: user.id }] : [])],
			orden: { columna: 'vence' },
			limite: 8,
		})
		if (!r.filas?.length) return 'No tienes tareas pendientes ahora mismo.'
		const hoy = new Date().toISOString().slice(0, 10)
		const vencidas = r.filas.filter(t => t.vence < hoy).length
		return `Tienes ${r.filas.length} tareas abiertas${vencidas ? `, **${vencidas} ya vencidas**` : ''}:\n\n${r.filas.map(t => `- ${t.titulo} (prioridad ${t.prioridad}, vence ${fecha(t.vence)}${t.vence < hoy ? ', vencida' : ''})`).join('\n')}`
	}

	// 9. clientes
	if (/clientes?|leads?|contactos/.test(m)) {
		const filtros = []
		if (/nuevo|hoy|semana|ultimo/.test(m)) filtros.push({ columna: 'creado_en', operador: 'gte', valor: new Date(Date.now() - 7 * 86_400_000).toISOString() })
		if (/nda/.test(m)) filtros.push({ columna: 'nda_firmado', operador: 'eq', valor: 1 })
		if (/oferta/.test(m)) filtros.push({ columna: 'fase', operador: 'eq', valor: 'oferta' })
		if (/cuantos/.test(m)) {
			const r = await usa('faro-db', 'query_table', { tabla: 'clientes', filtros, solo_contar: true })
			return `${perfil.esGestor ? 'En tu cartera hay' : 'Hay'} **${r.total} clientes**${filtros.length ? ' que cumplen eso' : ''}.`
		}
		const r = await usa('faro-db', 'query_table', { tabla: 'clientes', columnas: ['nombre', 'fase', 'origen', 'nda_firmado', 'creado_en'], filtros, orden: { columna: 'creado_en', descendente: true }, limite: 8 })
		if (!r.filas?.length) return 'No hay clientes que cumplan eso.'
		return `${perfil.esGestor ? 'Tus' : 'Los'} ${r.filas.length} clientes más recientes${filtros.length ? ' que cumplen eso' : ''}:\n\n| Cliente | Fase | Origen | NDA | Alta |\n|---|---|---|---|---|\n${r.filas.map(c => `| ${c.nombre} | ${c.fase.replace('_', ' ')} | ${c.origen} | ${c.nda_firmado ? 'sí' : 'no'} | ${fecha(c.creado_en)} |`).join('\n')}`
	}

	// 10. documentación interna (RAG)
	if (/que es|que son|como se|como hago|proceso|explica|diferencia|significa|para que sirve/.test(m)) {
		const r = await usa('faro-docs', 'buscar_documentacion', { pregunta: original, k: 2 })
		const [mejor] = r.resultados ?? []
		if (!mejor) return 'No encuentro nada sobre eso en la documentación interna.'
		const parrafo = mejor.texto.replace(/^## .+\n+/, '').split(/\n\n/).slice(0, 2).join('\n\n')
		return `${parrafo}\n\nFuente: *${mejor.titulo}*, apartado «${mejor.apartado}» (\`${mejor.fichero}\`).`
	}

	// 11. activos (contar o listar)
	if (/activos?|inmuebles?|viviendas?|pisos?|locales?|naves?|chalets?|suelos?|garajes?|cartera/.test(m)) {
		const { filtros, desc } = await filtrosActivos(m, usa)
		if (/cuant/.test(m)) {
			const r = await usa('faro-db', 'query_table', { tabla: 'activos', filtros, solo_contar: true })
			return `Hay **${r.total} activos**${desc ? ` (${desc})` : ''} en la cartera.`
		}
		const barato = /barat|economic|precio/.test(m)
		const r = await usa('faro-db', 'query_table', {
			tabla: 'activos',
			columnas: ['referencia', 'tipo', 'municipio', 'precio', 'estado'],
			filtros,
			orden: barato ? { columna: 'precio' } : { columna: 'creado_en', descendente: true },
			limite: 8,
		})
		if (!r.filas?.length) return `No hay activos${desc ? ` ${desc}` : ''} ahora mismo.`
		return `${barato ? 'Los más baratos' : 'Los últimos que han entrado'}${desc ? ` (${desc})` : ''}:\n\n${tablaActivos(r.filas)}`
	}

	return `Hola${nombre ? `, ${nombre}` : ''}. Estás en el **modo demo** de Faro: en lugar del modelo de lenguaje responde un motor de reglas, pero usa las mismas herramientas y permisos. Prueba por ejemplo:\n\n- ¿Cómo va la captación de clientes?\n- Viviendas en Valencia por menos de 150.000\n- Ficha del activo con una referencia (REO-1xx-xxx)\n- ¿De quién es ese activo? (como gestor verás que está oculto)\n- Escribe un correo a Carmen sobre ese activo\n- ¿Qué es un NPL?\n- Pásame en Excel los locales de Barcelona\n- Mis tareas pendientes`
}
