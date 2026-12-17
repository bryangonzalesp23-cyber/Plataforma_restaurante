import { Router } from "express";
import QRCode from 'qrcode';
import { pool } from "../db";

const router = Router();

router.get('/', async (req, res) => {
    try {
        const result = await pool.query(`
      SELECT
        m.*,
        (
          SELECT json_build_object(
            'id', p.id,
            'total', p.total,
            'estado', p.estado,
            'created_at', p.created_at
          )
          FROM pedidos p
          WHERE p.mesa_id = m.id
            AND p.estado NOT IN ('PAGADO', 'CANCELADO')
          ORDER BY p.created_at DESC
          LIMIT 1
        ) AS pedido_activo
      FROM mesas m
      ORDER BY m.id ASC
    `);
    res.json(result.rows);
    
    } catch (error) {
        
    }
})
