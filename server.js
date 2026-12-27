const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Render сам передаёт нужный порт через process.env.PORT
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));

const MAP_W = 1200;
const MAP_H = 700;
const CUBE_SIZE = 38;
const COIN_RADIUS = 11;
const COIN_COUNT = 6;
const SPEED = 270;
const DASH_SPEED = 680;
const DASH_DURATION = 0.16;
const DASH_COOLDOWN = 1.1;

const players = {};
const coins = [];

function randomColor() {
  const palette = [
    '#ff4d6d', '#4cc9f0', '#4ade80', '#facc15',
    '#c084fc', '#fb923c', '#2dd4bf', '#60a5fa'
  ];
  return palette[Math.floor(Math.random() * palette.length)];
}

function sanitizeColor(hex) {
  return typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex)
    ? hex
    : randomColor();
}

function sanitizeName(name) {
  if (typeof name !== 'string') return 'Игрок';
  const trimmed = name.trim().slice(0, 16);
  return trimmed.length > 0 ? trimmed : 'Игрок';
}

function spawnCoin() {
  const pad = 40;
  return {
    id: Math.random().toString(36).slice(2, 9),
    x: Math.round(pad + Math.random() * (MAP_W - pad * 2)),
    y: Math.round(pad + Math.random() * (MAP_H - pad * 2))
  };
}

for (let i = 0; i < COIN_COUNT; i++) {
  coins.push(spawnCoin());
}

function clampPlayer(p) {
  if (p.x < 0) p.x = 0;
  if (p.y < 0) p.y = 0;
  if (p.x > MAP_W - CUBE_SIZE) p.x = MAP_W - CUBE_SIZE;
  if (p.y > MAP_H - CUBE_SIZE) p.y = MAP_H - CUBE_SIZE;
}

io.on('connection', (socket) => {
  // Сразу отправляем размеры поля зрителям и новым игрокам
  socket.emit('init', {
    id: socket.id,
    mapW: MAP_W,
    mapH: MAP_H,
    cubeSize: CUBE_SIZE,
    coinRadius: COIN_RADIUS
  });

  socket.on('join', (data = {}) => {
    const existing = players[socket.id];
    if (existing) {
      existing.name = sanitizeName(data.name);
      existing.color = sanitizeColor(data.color);
      return;
    }

    players[socket.id] = {
      id: socket.id,
      name: sanitizeName(data.name),
      color: sanitizeColor(data.color),
      x: Math.random() * (MAP_W - CUBE_SIZE),
      y: Math.random() * (MAP_H - CUBE_SIZE),
      score: 0,
      keys: { up: false, down: false, left: false, right: false, dash: false },
      dashTimer: 0,
      dashCooldown: 0,
      dirX: 1,
      dirY: 0
    };
  });

  socket.on('input', (keys = {}) => {
    const p = players[socket.id];
    if (!p) return;
    p.keys.up = Boolean(keys.up);
    p.keys.down = Boolean(keys.down);
    p.keys.left = Boolean(keys.left);
    p.keys.right = Boolean(keys.right);
    p.keys.dash = Boolean(keys.dash);
  });

  socket.on('disconnect', () => {
    delete players[socket.id];
  });
});

let lastTime = Date.now();
const TICK_RATE = 30; // 30 обновлений в секунду

setInterval(() => {
  const now = Date.now();
  const dt = Math.min((now - lastTime) / 1000, 0.05);
  lastTime = now;

  const list = Object.values(players);

  // Движение игроков и рывок
  for (const p of list) {
    if (p.dashCooldown > 0) p.dashCooldown = Math.max(0, p.dashCooldown - dt);
    if (p.dashTimer > 0) p.dashTimer = Math.max(0, p.dashTimer - dt);

    let mx = 0;
    let my = 0;
    if (p.keys.left) mx -= 1;
    if (p.keys.right) mx += 1;
    if (p.keys.up) my -= 1;
    if (p.keys.down) my += 1;

    if (mx !== 0 || my !== 0) {
      const len = Math.hypot(mx, my);
      mx /= len;
      my /= len;
      p.dirX = mx;
      p.dirY = my;
    }

    if (p.keys.dash && p.dashCooldown === 0) {
      p.dashTimer = DASH_DURATION;
      p.dashCooldown = DASH_COOLDOWN;
    }

    if (p.dashTimer > 0) {
      p.x += p.dirX * DASH_SPEED * dt;
      p.y += p.dirY * DASH_SPEED * dt;
    } else {
      p.x += mx * SPEED * dt;
      p.y += my * SPEED * dt;
    }

    clampPlayer(p);
  }

  // Столкновения кубиков между собой (толкание)
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      const dx = (b.x + CUBE_SIZE / 2) - (a.x + CUBE_SIZE / 2);
      const dy = (b.y + CUBE_SIZE / 2) - (a.y + CUBE_SIZE / 2);
      const overlapX = CUBE_SIZE - Math.abs(dx);
      const overlapY = CUBE_SIZE - Math.abs(dy);

      if (overlapX > 0 && overlapY > 0) {
        if (overlapX < overlapY) {
          const push = overlapX / 2;
          const dir = dx >= 0 ? 1 : -1;
          a.x -= push * dir;
          b.x += push * dir;
        } else {
          const push = overlapY / 2;
          const dir = dy >= 0 ? 1 : -1;
          a.y -= push * dir;
          b.y += push * dir;
        }
        clampPlayer(a);
        clampPlayer(b);
      }
    }
  }

  // Подбор монет
  for (let c = coins.length - 1; c >= 0; c--) {
    const coin = coins[c];
    for (const p of list) {
      const cx = p.x + CUBE_SIZE / 2;
      const cy = p.y + CUBE_SIZE / 2;
      const dist = Math.hypot(cx - coin.x, cy - coin.y);
      if (dist < CUBE_SIZE / 2 + COIN_RADIUS + 4) {
        p.score += 1;
        coins[c] = spawnCoin();
        break;
      }
    }
  }

  // Рассылка состояния всем подключённым
  io.emit('state', {
    players: list.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      x: Math.round(p.x),
      y: Math.round(p.y),
      score: p.score,
      dashing: p.dashTimer > 0,
      dashReady: p.dashCooldown === 0
    })),
    coins
  });
}, 1000 / TICK_RATE);

server.listen(PORT, () => {
  console.log(`Сервер запущен: http://localhost:${PORT}`);
});