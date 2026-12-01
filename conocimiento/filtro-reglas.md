# Reglas de negocio del filtro inteligente

Estas reglas van SIEMPRE enteras en el prompt del buscador. Mandan sobre cualquier ejemplo.

- La tabla principal es `activos`. Devuelve siempre la columna `id` de `activos`.
- Categorías: REO (inmueble adjudicado, se compra el inmueble), NPL (se compra el préstamo con
  garantía hipotecaria), CDR (cesión de remate de una subasta).
- «Disponible», «reservado» y «vendido» son valores de `activos.estado`. Por defecto el equipo
  quiere ver activos que se pueden vender: si no dice nada del estado, no filtres por estado.
- «Ocupado», «con okupas», «libre» se refieren a `activos.ocupacion` (libre / ocupado / desconocido).
- «Sin fotos» = `activos.fotos = 0`. «Con pocas fotos» = menos de 5.
- «Publicado» / «en la web» = `activos.publicado = 1`.
- «Descuento» = diferencia entre `precio` y `valor_mercado`. «Un 40 % de descuento» = `precio <= valor_mercado * 0.6`.
- «Pisos» y «apartamentos» son `tipo = 'Vivienda'`. «Casas» son `tipo = 'Chalet'`.
- «Interesados» = filas en `cliente_activos` para ese activo (los clientes que lo siguen).
  «Interés alto» = `cliente_activos.interes = 'alto'`.
- «Lo nuevo», «lo que ha entrado» = `creado_en` en los últimos 30 días.
  «Actualizado» se refiere a `actualizado_en`.
- Las zonas pueden ser provincia (`provincia`) o municipio (`municipio`). Si el nombre existe como
  municipio y como provincia (Valencia, Málaga...), usa la provincia salvo que diga «ciudad de».
- Los datos de los propietarios (`propietarios`) no se usan para filtrar si quien busca es gestor.
