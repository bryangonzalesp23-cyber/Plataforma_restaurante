import { pool } from '../db.js';

async function seed() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Insertar mesas si no existen
    await client.query(`
      INSERT INTO mesas (codigo_qr, nombre, zona, estado)
      VALUES
        ('MESA-01-A', 'Mesa 01', 'Salón Principal', 'LIBRE'),
        ('MESA-02-B', 'Mesa 02', 'Salón Principal', 'LIBRE'),
        ('MESA-03-C', 'Mesa 03', 'Terraza', 'LIBRE'),
        ('MESA-04-D', 'Mesa 04', 'Terraza', 'LIBRE')
      ON CONFLICT (codigo_qr) DO NOTHING;
    `);

    // Insertar producto ejemplo si no existe
    const existeProd = await client.query(
      `SELECT id FROM productos WHERE nombre = 'Hamburguesa Clásica' LIMIT 1`
    );

    let productoId;
    if (existeProd.rows.length === 0) {
      const prodRes = await client.query(`
        INSERT INTO productos (categoria, nombre, descripcion, precio, estacion, disponible, etiquetas)
        VALUES (
          'Hamburguesas',
          'Hamburguesa Clásica',
          'Carne 100% res, queso cheddar, lechuga, tomate y papas fritas',
          8.50,
          'COCINA_CALIENTE',
          true,
          '["Popular"]'::jsonb
        )
        RETURNING id;
      `);
      productoId = prodRes.rows[0].id;

      // Grupo obligatorio: Término de cocción
      const grupoTermino = await client.query(`
        INSERT INTO grupos_modificadores (producto_id, nombre, obligatorio, seleccion_multiple)
        VALUES ($1, 'Término de cocción', true, false)
        RETURNING id;
      `, [productoId]);

      await client.query(`
        INSERT INTO opciones_modificador (grupo_id, nombre, precio_extra)
        VALUES
          ($1, 'Término medio', 0),
          ($1, 'Bien cocida', 0),
          ($1, 'Tres cuartos', 0);
      `, [grupoTermino.rows[0].id]);

      // Grupo opcional: Personalización / Extras
      const grupoExtras = await client.query(`
        INSERT INTO grupos_modificadores (producto_id, nombre, obligatorio, seleccion_multiple)
        VALUES ($1, 'Ajustes y extras', false, true)
        RETURNING id;
      `, [productoId]);

      await client.query(`
        INSERT INTO opciones_modificador (grupo_id, nombre, precio_extra)
        VALUES
          ($1, 'Sin cebolla', 0),
          ($1, 'Sin tomate', 0),
          ($1, 'Tocino extra', 1.50);
      `, [grupoExtras.rows[0].id]);
    }

    await client.query('COMMIT');
    console.log('Seed ejecutado correctamente');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error en seed:', err);
  } finally {
    client.release();
    await pool.end();
  }
}

seed();