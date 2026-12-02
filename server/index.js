import { createApp } from "./app.js";
import { advanceStagedLeagues } from "./competitions.js";
const app = await createApp({ logger: true });
const advance = () => {
  try {
    advanceStagedLeagues(app.db);
  } catch (error) {
    app.log.error(error, "Could not advance staged leagues");
  }
};
advance();
const leagueClock = setInterval(advance, 30_000).unref();
await app.listen({
  host: process.env.HOST || "127.0.0.1",
  port: Number(process.env.PORT) || 8080,
});
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, async () => {
    clearInterval(leagueClock);
    await app.close();
    process.exit(0);
  });
