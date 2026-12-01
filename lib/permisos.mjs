// QUÉ PUEDE HACER FARO SEGÚN QUIÉN PREGUNTA.
//
// El rol llega verificado por el origen de datos (nunca del cuerpo de la petición). Aquí se
// traduce a tres cosas que NO dependen de que el modelo obedezca:
//   1. qué herramientas de Claude Code existen en la conversación (`tools`): para nadie están
//      Bash, Write, Edit, NotebookEdit ni Task. Con `bypassPermissions` + el preset
//      `claude_code`, `allowedTools` no basta para quitarlas: hay que no ofrecerlas.
//   2. qué tablas puede pedir `query_table` (la contabilidad solo la ve quien tiene permiso).
//   3. qué reglas se le escriben en el prompt (lo que sí se pide por la vía de tarea).

export const ROLES_ADMIN = new Set(['admin', 'owner'])
export const ROLES_GESTOR = new Set(['gestor', 'gestor_comercial'])

// tablas de contabilidad y bancos: solo para quien tenga el permiso explícito
const RE_CONTABILIDAD = /^(contabilidad_|banco_)/

export const perfilDe = user => {
	const role = typeof user?.role === 'string' ? user.role : ''
	const esAdmin = ROLES_ADMIN.has(role)
	return {
		role,
		esAdmin,
		esGestor: ROLES_GESTOR.has(role),
		esRestringido: !esAdmin,
		puedeContabilidad: user?.veContabilidad === true,
	}
}

// herramientas BUILT-IN de Claude Code disponibles. Las MCP (faro-db, faro-correo...) van
// aparte y se autorizan con `allowedTools`.
//  - admin: leer ficheros del espacio de trabajo y buscar en internet.
//  - gestor: solo buscar en internet. Sin WebFetch, que podría apuntar a servicios internos.
export const herramientasBuiltin = ({ mode, perfil }) => {
	if (mode === 'explainer') return []
	if (perfil.esAdmin) return ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch']
	return ['WebSearch']
}

// segunda red por si alguien amplía `tools` sin querer: estas NUNCA se ofrecen
export const HERRAMIENTAS_PROHIBIDAS = ['Bash', 'BashOutput', 'KillShell', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Task', 'Agent', 'TodoWrite']

/** ¿puede esta persona consultar esta tabla con query_table / describe_table? */
export const tablaPermitida = (tabla, perfil) => !RE_CONTABILIDAD.test(String(tabla)) || perfil.puedeContabilidad

/** las reglas de permisos que se le escriben al asistente en el prompt */
export const reglasDePermisos = perfil => {
	const base = perfil.esAdmin
		? 'Con quien hablas es administrador: tiene acceso a toda la empresa y a todos los datos que la base le deja leer.'
		: 'Con quien hablas es del equipo comercial (gestor). Tiene acceso de lectura a sus clientes y a la cartera de activos; no administra la plataforma.'
	const contabilidad = perfil.puedeContabilidad
		? 'Esta persona sí puede ver la contabilidad de la empresa.'
		: 'La contabilidad (movimientos, facturas, bancos) NO es para esta persona. Si la pide, di en una frase que no está disponible con su perfil. No la consultes ni la resumas.'

	if (perfil.esAdmin) {
		return `

PERMISOS
${base}
${contabilidad}
Nunca modificas código, ficheros ni la configuración del servidor desde este chat: no tienes herramientas para eso. Si te piden un cambio de la plataforma, prepara una tarea como solicitud de cambio.`
	}
	return `

PERMISOS (no se negocian)
${base}
${contabilidad}
- NO puedes modificar código, ficheros, base de datos ni configuración. No lo ofrezcas ni lo simules.
- Si te piden un cambio en la plataforma («añade un botón», «corrige este fallo»), lo ÚNICO que haces es proponer una SOLICITUD DE CAMBIO como tarea, con un bloque \`\`\`action name="Solicitud de cambio"\`\`\` (JSON {"action":"createTask","args":{"title":"Solicitud de cambio: ...","description":"qué se pide, dónde y por qué","priority":"medium"}}). La persona la confirma con un botón.
- El correo solo puede salir de SU buzón propio o del buzón común de la empresa. Nunca del buzón de otra persona.`
}
