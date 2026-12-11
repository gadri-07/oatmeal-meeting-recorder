import "dotenv/config";
import express from "express";

const app = express();
const PORT = Number(process.env.PORT) || 3001;
const RECALL_REGION = process.env.RECALL_REGION || "us-west-2";

// A simple "are you alive?" check
app.get("/health", (_req, res) => {
  res.send("ok");
});

// The desktop app asks for this before starting the Recall SDK.
// The region isn't secret, but keeping it here makes .env the one place to configure it.
app.get("/api/config", (_req, res) => {
  res.json({ recallApiUrl: `https://${RECALL_REGION}.recall.ai` });
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
