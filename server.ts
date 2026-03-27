import express from "express";
import { createServer as createViteServer } from "vite";
import Database from "better-sqlite3";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const JWT_SECRET = process.env.JWT_SECRET || "super-secret-key";
const db = new Database("events.db");

// Initialize Database
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    role TEXT DEFAULT 'user'
  );

  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    date TEXT NOT NULL,
    location TEXT NOT NULL,
    price REAL NOT NULL,
    category TEXT,
    image_url TEXT,
    total_tickets INTEGER NOT NULL,
    available_tickets INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    event_id INTEGER NOT NULL,
    quantity INTEGER NOT NULL,
    total_price REAL NOT NULL,
    booking_date TEXT DEFAULT CURRENT_TIMESTAMP,
    qr_code TEXT,
    FOREIGN KEY (user_id) REFERENCES users (id),
    FOREIGN KEY (event_id) REFERENCES events (id)
  );
`);

// Seed some events if empty
const eventsCount = db.prepare("SELECT COUNT(*) as count FROM events").get() as { count: number };
if (eventsCount.count === 0) {
  const seedEvents = [
    {
      title: "Tech Innovation Summit 2026",
      description: "Join industry leaders for a day of deep dives into AI, Quantum Computing, and the future of the web.",
      date: "2026-05-15T09:00:00",
      location: "San Francisco, CA",
      price: 299.00,
      category: "Technology",
      image_url: "https://picsum.photos/seed/tech/800/600",
      total_tickets: 500,
      available_tickets: 500
    },
    {
      title: "Global Music Festival",
      description: "Experience a weekend of diverse musical performances from around the world.",
      date: "2026-07-20T16:00:00",
      location: "Austin, TX",
      price: 150.00,
      category: "Music",
      image_url: "https://picsum.photos/seed/music/800/600",
      total_tickets: 2000,
      available_tickets: 2000
    },
    {
      title: "Gourmet Food Expo",
      description: "Taste the finest cuisines and learn from world-renowned chefs.",
      date: "2026-06-10T11:00:00",
      location: "New York, NY",
      price: 75.00,
      category: "Food",
      image_url: "https://picsum.photos/seed/food/800/600",
      total_tickets: 1000,
      available_tickets: 1000
    }
  ];

  const insertEvent = db.prepare(`
    INSERT INTO events (title, description, date, location, price, category, image_url, total_tickets, available_tickets)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  seedEvents.forEach(e => {
    insertEvent.run(e.title, e.description, e.date, e.location, e.price, e.category, e.image_url, e.total_tickets, e.available_tickets);
  });
}

const app = express();
app.use(express.json());

// Auth Middleware
const authenticateToken = (req: any, res: any, next: any) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) return res.status(401).json({ error: "Unauthorized" });

  jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
    if (err) return res.status(403).json({ error: "Forbidden" });
    req.user = user;
    next();
  });
};

// API Routes
app.post("/api/auth/register", async (req, res) => {
  const { name, email, password } = req.body;
  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    const result = db.prepare("INSERT INTO users (name, email, password) VALUES (?, ?, ?)").run(name, email, hashedPassword);
    const user = { id: result.lastInsertRowid, name, email, role: 'user' };
    const token = jwt.sign(user, JWT_SECRET);
    res.json({ user, token });
  } catch (error) {
    res.status(400).json({ error: "Email already exists" });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const { email, password } = req.body;
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email) as any;

  if (user && await bcrypt.compare(password, user.password)) {
    const { password: _, ...userWithoutPassword } = user;
    const token = jwt.sign(userWithoutPassword, JWT_SECRET);
    res.json({ user: userWithoutPassword, token });
  } else {
    res.status(401).json({ error: "Invalid credentials" });
  }
});

app.get("/api/events", (req, res) => {
  const events = db.prepare("SELECT * FROM events ORDER BY date ASC").all();
  res.json(events);
});

app.get("/api/events/:id", (req, res) => {
  const event = db.prepare("SELECT * FROM events WHERE id = ?").get(req.params.id);
  if (!event) return res.status(404).json({ error: "Event not found" });
  res.json(event);
});

app.post("/api/bookings", authenticateToken, (req: any, res) => {
  const { event_id, quantity } = req.body;
  const user_id = req.user.id;

  const event = db.prepare("SELECT * FROM events WHERE id = ?").get(event_id) as any;
  if (!event) return res.status(404).json({ error: "Event not found" });
  if (event.available_tickets < quantity) return res.status(400).json({ error: "Not enough tickets available" });

  const total_price = event.price * quantity;
  const qr_code = `TICKET-${Date.now()}-${user_id}-${event_id}`;

  const transaction = db.transaction(() => {
    db.prepare("UPDATE events SET available_tickets = available_tickets - ? WHERE id = ?").run(quantity, event_id);
    const result = db.prepare("INSERT INTO bookings (user_id, event_id, quantity, total_price, qr_code) VALUES (?, ?, ?, ?, ?)").run(user_id, event_id, quantity, total_price, qr_code);
    return result.lastInsertRowid;
  });

  try {
    const bookingId = transaction();
    res.json({ id: bookingId, qr_code, total_price });
  } catch (error) {
    res.status(500).json({ error: "Booking failed" });
  }
});

app.get("/api/my-tickets", authenticateToken, (req: any, res) => {
  const tickets = db.prepare(`
    SELECT b.*, e.title as event_title, e.date as event_date, e.location as event_location, e.image_url
    FROM bookings b
    JOIN events e ON b.event_id = e.id
    WHERE b.user_id = ?
    ORDER BY b.booking_date DESC
  `).all(req.user.id);
  res.json(tickets);
});

// Admin Routes
app.post("/api/admin/events", authenticateToken, (req: any, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  const { title, description, date, location, price, category, image_url, total_tickets } = req.body;
  
  const result = db.prepare(`
    INSERT INTO events (title, description, date, location, price, category, image_url, total_tickets, available_tickets)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(title, description, date, location, price, category, image_url, total_tickets, total_tickets);
  
  res.json({ id: result.lastInsertRowid });
});

app.get("/api/admin/stats", authenticateToken, (req: any, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: "Admin only" });
  
  const totalSales = db.prepare("SELECT SUM(total_price) as total FROM bookings").get() as any;
  const totalBookings = db.prepare("SELECT COUNT(*) as count FROM bookings").get() as any;
  const totalUsers = db.prepare("SELECT COUNT(*) as count FROM users").get() as any;
  const eventStats = db.prepare(`
    SELECT e.title, COUNT(b.id) as bookings, SUM(b.quantity) as tickets_sold
    FROM events e
    LEFT JOIN bookings b ON e.id = b.event_id
    GROUP BY e.id
  `).all();

  res.json({
    totalSales: totalSales.total || 0,
    totalBookings: totalBookings.count,
    totalUsers: totalUsers.count,
    eventStats
  });
});

// Vite middleware for development
if (process.env.NODE_ENV !== "production") {
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: "spa",
  });
  app.use(vite.middlewares);
} else {
  app.use(express.static("dist"));
  app.get("*", (req, res) => {
    res.sendFile(path.resolve(__dirname, "dist", "index.html"));
  });
}

const PORT = 3000;
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
