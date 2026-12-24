import { Router } from 'express';
import { pool } from '../db.js';

// Instancia modular para agrupar las rutas de pedidos, KDS y estados de cocina.
const router = Router();

// ============================================================================
// POST / — Crea un pedido completo (mesa QR, salón, takeout o delivery)
// usando una transacción ACID para que no queden pedidos ni mesas a medias.
// ============================================================================
router.post('/', async (req, res) => {
  // Extrae los datos del pedido y valores por defecto para montos opcionales.
  const {
    mesa_codigo,
    tipo_pedido = 'MESA',
    cliente_nombre,
    direccion_entrega,
    descuento = 0,
    propina = 0,
    costo_envio = 0,
    items,
  } = req.body;

  // Frena temprano si no hay ítems para no abrir una conexión a PostgreSQL.
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'El pedido debe tener al menos un ítem' });
  }

  // Reserva un cliente dedicado del pool para ejecutar BEGIN/COMMIT/ROLLBACK juntos.
  const client = await pool.connect();

  try {
    // Abre la transacción ACID.
    await client.query('BEGIN');

    let mesaId = null;
    let mesaNombre = tipo_pedido;

    // Si el pedido viene de una mesa, valida el QR y la marca como OCUPADA.
    if (mesa_codigo) {
      const mesaRes = await client.query(
        'SELECT id, nombre FROM mesas WHERE codigo_qr = $1',
        [mesa_codigo]
      );
      if (mesaRes.rows.length === 0) throw new Error('Código de mesa no válido');

      mesaId = mesaRes.rows[0].id;
      mesaNombre = mesaRes.rows[0].nombre;

      await client.query("UPDATE mesas SET estado = 'OCUPADA' WHERE id = $1", [mesaId]);
    }

    // Busca todos los productos solicitados en una sola consulta para evitar N+1.
    const ids = [...new Set(items.map((i) => i.producto_id))];
    const prodRes = await client.query(
      'SELECT id, nombre, precio, estacion, disponible FROM productos WHERE id = ANY($1)',
      [ids]
    );
    const catalogo = new Map(prodRes.rows.map((p) => [p.id, p]));

    // Valida disponibilidad y recalcula el subtotal en servidor (nunca confiar en el cliente).
    let subtotal = 0;
    const itemsPreparados = items.map((item) => {
      const prod = catalogo.get(Number(item.producto_id));
      if (!prod || !prod.disponible) {
        throw new Error(`Producto no disponible: ${item.producto_id}`);
      }

      const cantidad = Number(item.cantidad || 1);
      // Suma el costo extra de cada modificador si existe.
      const extras = (item.modificadores || []).reduce(
        (sum, m) => sum + Number(m.precio_extra || 0),
        0
      );
      const precioUnit = Number(prod.precio);
      subtotal += (precioUnit + extras) * cantidad;

      // Normaliza el ítem con datos oficiales de la BD antes de insertarlo.
      return {
        producto_id: prod.id,
        producto_nombre: prod.nombre,
        cantidad,
        precio_unitario: precioUnit,
        modificadores: item.modificadores || [],
        notas: item.notas || null,
        estacion: prod.estacion,
      };
    });

    // Calcula el total final evitando números negativos.
    const total = Math.max(
      0,
      subtotal - Number(descuento) + Number(propina) + Number(costo_envio)
    );

    // Inserta la cabecera del pedido y recupera el registro creado.
    const pedidoRes = await client.query(
      `INSERT INTO pedidos
        (mesa_id, tipo_pedido, estado, cliente_nombre, direccion_entrega,
         subtotal, descuento, propina, costo_envio, total)
       VALUES ($1, $2, 'RECIBIDO', $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        mesaId, tipo_pedido, cliente_nombre || null, direccion_entrega || null,
        subtotal, descuento, propina, costo_envio, total,
      ]
    );
    const pedido = pedidoRes.rows[0];

    // Inserta cada renglón en pedido_items conservando modificadores en JSONB.
    const itemsInsertados = [];
    for (const item of itemsPreparados) {
      const ins = await client.query(
        `INSERT INTO pedido_items
          (pedido_id, producto_id, cantidad, precio_unitario, modificadores, notas, estacion)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
         RETURNING *`,
        [
          pedido.id, item.producto_id, item.cantidad, item.precio_unitario,
          JSON.stringify(item.modificadores), item.notas, item.estacion,
        ]
      );
      itemsInsertados.push({ ...ins.rows[0], producto_nombre: item.producto_nombre });
    }

    // Confirma todos los cambios si no hubo fallos.
    await client.query('COMMIT');

    // Notifica a cocina (KDS) y al mapa de mesas en tiempo real.
    const comandaCompleta = { ...pedido, mesa_nombre: mesaNombre, items: itemsInsertados };
    const io = req.app.get('io');
    io.emit('nueva_comanda_kds', comandaCompleta);
    if (mesaId) io.emit('mesa_actualizada', { id: mesaId, estado: 'OCUPADA' });

    res.status(201).json(comandaCompleta);
  } catch (err) {
    // Revierte toda la transacción si algo falló.
    await client.query('ROLLBACK');
    res.status(400).json({ error: err.message });
  } finally {
    // Devuelve la conexión al pool pase lo que pase.
    client.release();
  }
});

// ============================================================================
// GET /kds — Devuelve las comandas activas agrupadas con sus ítems para la
// pantalla de cocina, con filtro opcional por estación (?estacion=...).
// ============================================================================
router.get('/kds', async (req, res) => {
  const { estacion } = req.query;

  try {
    // Une pedidos, mesas, ítems y productos; usa json_agg para armar el arreglo de cocina.
    const result = await pool.query(`
      SELECT
        p.id, p.tipo_pedido, p.estado, p.clinte_nombre, p.created_at,
        COALESCE(m.nombre, p.tipo_pedido) AS mesa_nombre,
        json_agg(
          json_build_object(
            'id', pi.id,
            'producto_nombre', pr.nombre,
            'cantidad', pi.cantidad,
            'modificadores', pi.modificadores,
            'notas', pi.notas,
            'estacion', pi.estacion,
            'estado_cocina', pi.estado_cocina
          ) ORDER BY pi.id ASC
        ) AS items
      FROM pedidos p
      LEFT JOIN mesas m ON p.mesa_id = m.id
      JOIN pedido_items pi ON pi.pedido_id = p.id
      JOIN productos pr ON pr.id = pi.producto_id
      WHERE p.estado IN ('RECIBIDO', 'EN_PREPARACION')
        AND ($1::text IS NULL OR pi.estacion = $1)
      GROUP BY p.id, m.nombre
      ORDER BY p.created_at ASC
    `, [estacion || null]);

    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// PATCH /:id/preparar — Pasa una comanda de RECIBIDO a EN_PREPARACION
// y avisa a los clientes conectados por Socket.io.
// ============================================================================
router.patch('/:id/preparar', async (req, res) => {
  try {
    // Solo avanza si el pedido sigue en RECIBIDO para evitar retrocesos o duplicados.
    const result = await pool.query(
      `UPDATE pedidos SET estado = 'EN_PREPARACION'
       WHERE id = $1 AND estado = 'RECIBIDO' RETURNING *`
      [req.params.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Pedido no encontrado' });

    // Emite el nuevo estado para sincronizar KDS y meseros.
    req.app.get('io').emit('comanda_estado_actualizado', {
      pedido_id: Number(req.params.id),
      estado: 'EN_PREPARACION',
    });

    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ============================================================================
// PATCH /item/:itemId/estado — Actualiza el estado de cocina de un platillo
// puntual (PENDIENTE, PREPARANDO o LISTO).
// ============================================================================
router.patch('/item/:itemId/estado', async (req, res) => {
  const { estado_cocina } = req.body;
  if (!['PENDIENTE', 'PREPARANDO', 'LISTO'].includes(estado_cocina)) {
    return res.status(400).json({ error: 'estado_cocina no valido'});
   }
    try {
      const result = await pool.query(
        'UPDATE pedido_items SET estado_cocina = $1 WHERE id = $2 RETURNING *',
        [estado_cocina, req.params.itemId]
      );
      if (!result.rows.length) return res.status(404).json({ error: 'Item no encontrado'});

      const item = result.rows[0];
      req.app.get('io').emit('item_kds_actualizado', {
        pedido_id: item.pedido_id,
        item_id: item.id,
        estacion: item.estacion,
        estado_cocina: item.estado_cocina,
      });
      res.json(item)
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
});