const { PORT } = require('./config/env');
const { initDatabase } = require('./db');
const { seedDatabase } = require('./db/seed');
const { createApp } = require('./app');

async function bootstrap() {
  await initDatabase();
  await seedDatabase();

  const app = createApp();
  app.listen(PORT, () => {
    console.log(`Picnic Party Secure Backend running on http://localhost:${PORT}`);
  });
}

bootstrap().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
