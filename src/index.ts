import "dotenv/config";
import { createApp } from "./app.js";
import { getConfig } from "./config/index.js";
import { disconnectPrisma, getPrismaClient } from "./db/client.js";
import { createPrismaStore } from "./db/store.js";

const config = getConfig();
const prisma = getPrismaClient();
const store = createPrismaStore(prisma);
const app = createApp({ config, store });

process.on("SIGTERM", async () => {
  console.log("SIGTERM received, shutting down gracefully...");
  await disconnectPrisma();
  process.exit(0);
});

process.on("SIGINT", async () => {
  console.log("SIGINT received, shutting down gracefully...");
  await disconnectPrisma();
  process.exit(0);
});

const port = config.PORT;
app.listen(port, () => {
  console.log(`Bringin' It Home server running on port ${port}`);
  console.log(`   Environment: ${config.NODE_ENV}`);
  console.log(`   API Base: ${config.API_BASE_URL}`);
});
