import "dotenv/config";
import express from "express";

const app = express();
const PORT = Number(process.env.PORT) || 3001;

// A simple "are you alive?" check
app.get("/health", (_req, res) => {
  res.send("ok");
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
