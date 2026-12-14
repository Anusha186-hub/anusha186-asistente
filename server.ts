import "dotenv/config";
import express, { type Request, type Response } from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === "production";

interface ChatMessage {
  role: "user" | "assistant" | "system";
  content: string;
}

const geminiApiKey = process.env.GEMINI_API_KEY?.trim();
const ai = geminiApiKey
  ? new GoogleGenAI({
      apiKey: geminiApiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    })
  : null;

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  app.get("/api/health", (_req: Request, res: Response) => {
    res.json({
      ok: true,
      ollamaConfigured: Boolean(process.env.OLLAMA_BASE_URL?.trim()),
      geminiConfigured: Boolean(geminiApiKey),
    });
  });

  app.post("/api/chat", async (req: Request, res: Response) => {
    const body = req.body as {
      model?: string;
      messages?: ChatMessage[];
      stream?: boolean;
    };

    const messages = Array.isArray(body.messages) ? body.messages : [];
    if (messages.length === 0) {
      res.status(400).json({ error: "Se requiere al menos un mensaje." });
      return;
    }

    const ollamaBaseUrl = process.env.OLLAMA_BASE_URL?.trim();
    if (ollamaBaseUrl) {
      try {
        const cleanBase = ollamaBaseUrl.replace(/\/+$/, "");
        const upstream = await fetch(`${cleanBase}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: body.model || "llama3.2:3b",
            messages,
            stream: false,
          }),
        });

        if (upstream.ok) {
          const data = (await upstream.json()) as Record<string, unknown>;
          res.json(data);
          return;
        }
      } catch {
        // Fallback to Gemini below if configured
      }
    }

    if (!ai) {
      res.status(503).json({
        error:
          "No hay ningún proveedor configurado. Configura OLLAMA_BASE_URL o GEMINI_API_KEY en el servidor.",
      });
      return;
    }

    try {
      const systemMessages = messages
        .filter((m) => m.role === "system" && typeof m.content === "string")
        .map((m) => m.content.trim())
        .filter(Boolean);

      const contents = messages
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: String(m.content ?? "") }],
        }));

      const requestedModel = (body.model || "").trim();
      const geminiModel =
        requestedModel === "gemini-3.5-flash-lite"
          ? "gemini-3.5-flash-lite"
          : "gemini-4-hydrogen";

      const response = await ai.models.generateContent({
        model: geminiModel,
        contents,
        config:
          systemMessages.length > 0
            ? { systemInstruction: systemMessages.join("\n") }
            : undefined,
      });

      const content = response.text?.trim() || "No se recibió respuesta del modelo.";
      res.json({
        model: geminiModel,
        message: {
          role: "assistant",
          content,
        },
        done: true,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Error al comunicarse con el asistente.";
      res.status(500).json({ error: message });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, "index.html");
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send("Build not found");
      }
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
