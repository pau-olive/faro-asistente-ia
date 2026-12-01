-- Faro sobre Supabase (Postgres con RLS).
--
-- Es el mismo modelo de datos que la demo SQLite (scripts/seed-demo.mjs), con las políticas
-- RLS que en la demo se emulan con CTE (lib/datos/sqlite.mjs). Faro firma cada consulta con el
-- access token del usuario, así que estas políticas deciden qué filas ve el asistente.
--
-- El rol va en app_metadata del usuario de Supabase Auth:
--   { "role": "admin" | "gestor", "ve_contabilidad": true | false }
-- (app_metadata solo lo puede escribir el backend, no el propio usuario).
--
-- Ejecutar en el editor SQL del proyecto. Después:
--   cp docs/schema.example.json data/schema.json   (o generarlo desde information_schema)
--   FARO_DATOS=supabase + SUPABASE_URL + SUPABASE_ANON_KEY en .env

-- --- ayudantes ---------------------------------------------------------------
create or replace function public.faro_rol() returns text
language sql stable as $$
	select coalesce(auth.jwt() -> 'app_metadata' ->> 'role', 'gestor')
$$;

create or replace function public.faro_es_admin() returns boolean
language sql stable as $$
	select public.faro_rol() in ('admin', 'owner')
$$;

create or replace function public.faro_ve_contabilidad() returns boolean
language sql stable as $$
	select coalesce((auth.jwt() -> 'app_metadata' ->> 've_contabilidad')::boolean, false)
$$;

-- --- tablas ------------------------------------------------------------------
create table if not exists public.usuarios (
	id uuid primary key references auth.users(id) on delete cascade,
	nombre text not null,
	rol text not null check (rol in ('admin', 'gestor')),
	email text not null,
	ve_contabilidad boolean not null default false
);

create table if not exists public.propietarios (
	id uuid primary key default gen_random_uuid(),
	nombre text not null,
	tipo text not null,
	email_contacto text,
	telefono_contacto text,
	persona_contacto text
);

create table if not exists public.activos (
	id uuid primary key default gen_random_uuid(),
	referencia text not null unique,
	categoria text not null,
	tipo text not null,
	direccion text not null,
	municipio text not null,
	provincia text not null,
	precio integer not null,
	valor_mercado integer,
	superficie integer,
	habitaciones integer,
	banos integer,
	estado text not null,
	ocupacion text not null,
	publicado boolean not null default false,
	fotos integer not null default 0,
	propietario_id uuid references public.propietarios(id),
	creado_en timestamptz not null default now(),
	actualizado_en timestamptz not null default now()
);

create table if not exists public.clientes (
	id uuid primary key default gen_random_uuid(),
	nombre text not null,
	telefono text,
	email text,
	fase text not null,
	origen text not null,
	gestor_id uuid references public.usuarios(id),
	nda_firmado boolean not null default false,
	presupuesto integer,
	creado_en timestamptz not null default now(),
	ultima_actividad timestamptz
);

create table if not exists public.cliente_activos (
	cliente_id uuid references public.clientes(id) on delete cascade,
	activo_id uuid references public.activos(id) on delete cascade,
	interes text not null,
	creado_en timestamptz not null default now(),
	primary key (cliente_id, activo_id)
);

create table if not exists public.eventos (
	id bigint generated always as identity primary key,
	cliente_id uuid references public.clientes(id) on delete cascade,
	tipo text not null,
	resumen text not null,
	creado_en timestamptz not null default now()
);

create table if not exists public.tareas (
	id bigint generated always as identity primary key,
	titulo text not null,
	estado text not null,
	prioridad text not null,
	vence date,
	asignada_a uuid references public.usuarios(id),
	cliente_id uuid references public.clientes(id),
	creado_en timestamptz not null default now()
);

create table if not exists public.operaciones (
	id bigint generated always as identity primary key,
	activo_id uuid references public.activos(id),
	cliente_id uuid references public.clientes(id),
	fase text not null,
	precio_oferta integer,
	precio_final integer,
	fecha_notaria date,
	creado_en timestamptz not null default now()
);

create table if not exists public.contabilidad_movimientos (
	id bigint generated always as identity primary key,
	fecha date not null,
	concepto text not null,
	importe numeric(12, 2) not null
);

-- --- RLS: las mismas reglas que la demo ---------------------------------------
alter table public.usuarios enable row level security;
alter table public.propietarios enable row level security;
alter table public.activos enable row level security;
alter table public.clientes enable row level security;
alter table public.cliente_activos enable row level security;
alter table public.eventos enable row level security;
alter table public.tareas enable row level security;
alter table public.operaciones enable row level security;
alter table public.contabilidad_movimientos enable row level security;

-- todo el equipo ve la cartera de activos y la lista de usuarios
create policy activos_lectura on public.activos for select to authenticated using (true);
create policy usuarios_lectura on public.usuarios for select to authenticated using (true);

-- los propietarios solo los lee administración (al gestor, además, Faro le tapa los nombres)
create policy propietarios_admin on public.propietarios for select to authenticated using (public.faro_es_admin());

-- un gestor ve sus clientes y lo que cuelga de ellos; administración lo ve todo
create policy clientes_lectura on public.clientes for select to authenticated
	using (public.faro_es_admin() or gestor_id = auth.uid());
create policy cliente_activos_lectura on public.cliente_activos for select to authenticated
	using (public.faro_es_admin() or cliente_id in (select id from public.clientes where gestor_id = auth.uid()));
create policy eventos_lectura on public.eventos for select to authenticated
	using (public.faro_es_admin() or cliente_id in (select id from public.clientes where gestor_id = auth.uid()));
create policy operaciones_lectura on public.operaciones for select to authenticated
	using (public.faro_es_admin() or cliente_id in (select id from public.clientes where gestor_id = auth.uid()));
create policy tareas_lectura on public.tareas for select to authenticated
	using (public.faro_es_admin() or asignada_a = auth.uid());

-- la contabilidad, solo con el permiso explícito
create policy contabilidad_lectura on public.contabilidad_movimientos for select to authenticated
	using (public.faro_ve_contabilidad());

-- --- SQL libre de solo lectura para el filtro inteligente ----------------------
-- SECURITY INVOKER: se ejecuta con el rol y las RLS de quien llama. STABLE: Postgres no deja
-- escribir desde ella (INSERT/UPDATE/DELETE fallan). Una sola sentencia SELECT/WITH, 8 s y
-- como mucho 500 filas.
create or replace function public.faro_sql_consulta(q text)
returns setof jsonb
language plpgsql
security invoker
stable
set search_path = public
set statement_timeout = '8s'
as $$
declare
	limpio text := regexp_replace(btrim(q), ';\s*$', '');
begin
	if limpio !~* '^(select|with)\s' then
		raise exception 'Solo se admite una consulta SELECT (o WITH ... SELECT).';
	end if;
	if position(';' in limpio) > 0 then
		raise exception 'Una sola sentencia, sin punto y coma.';
	end if;
	if limpio ~* '\m(pg_catalog|pg_read|pg_sleep|dblink|lo_import|copy)\M|\mauth\s*\.|\mstorage\s*\.' then
		raise exception 'La consulta usa un esquema o función no permitidos.';
	end if;
	return query execute format('select to_jsonb(t) from (%s) t limit 500', limpio);
end;
$$;

revoke all on function public.faro_sql_consulta(text) from public, anon;
grant execute on function public.faro_sql_consulta(text) to authenticated;
