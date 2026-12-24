import express from 'express';
import http from 'http';
import cors from 'cors';
import dotenv from 'dotenv';
import { Server } from 'socket.io';
import { pool, verificarConexionDB } from './src/config/db.js';
import mesasRoutes from './src/config/routes/mesas.routes.js';
import menuRoutes from './src/config/routes/menu.routes.js';
import pedidosRoutes from './src/config/routes/pedidos.routes.js';

dotenv.config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'PATCH'],
  },
});

app.use(cors({ methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] }));
app.use(express.json());

// Expone Socket.io a las rutas mediante req.app.get('io')
app.set('io', io);

// Rutas del Sistema 06
app.use('/api/mesas', mesasRoutes);
app.use('/api/menu', menuRoutes);
app.use('/api/pedidos', pedidosRoutes);

app.get('/api/health', async (req, res) => {
  try {
    const result = await pool.query('SELECT COUNT(*)::int AS mesas FROM mesas');
    res.json({ ok: true, mesasRegistradas: result.rows[0].mesas });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

io.on('connection', (socket) => {
  console.log('Cliente conectado por WebSocket:', socket.id);

  socket.on('unirse_sala', (sala) => {
    socket.join(sala);
    console.log(`Socket ${socket.id} se unió a ${sala}`);
  });

  socket.on('disconnect', () => {
    console.log('Cliente desconectado:', socket.id);
  });
});

const PORT = process.env.PORT || 3000;

verificarConexionDB()
  .then(() => {
    server.listen(PORT, () => {
      console.log(`Servidor corriendo en http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('No se pudo iniciar el servidor por error en DB:', err);
  });