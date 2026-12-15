import "dotenv/config";
import express, { type Request, type Response } from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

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
      const primaryModel =
        requestedModel === "gemini-3.5-flash-lite"
          ? "gemini-3.5-flash-lite"
          : "gemini-4-hydrogen";
      const modelCandidates =
        primaryModel === "gemini-3.5-flash-lite"
          ? ["gemini-3.5-flash-lite", "gemini-4-hydrogen", "gemini-3.5-flash-lite"]
          : ["gemini-4-hydrogen", "gemini-3.5-flash-lite", "gemini-3.5-flash-lite"];

      let usedModel = primaryModel;
      let response: Awaited<ReturnType<typeof ai.models.generateContent>> | null = null;
      let lastErr: unknown = null;

      for (let i = 0; i < modelCandidates.length; i++) {
        const candidate = modelCandidates[i];
        const hasFallback = i < modelCandidates.length - 1;
        try {
          const callPromise = ai.models.generateContent({
            model: candidate,
            contents,
            config:
              systemMessages.length > 0
                ? { systemInstruction: systemMessages.join("\n") }
                : undefined,
          });
          response = hasFallback
            ? await Promise.race([
                callPromise,
                new Promise<never>((_, reject) =>
                  setTimeout(() => reject(new Error("Primary model timed out")), 10000)
                ),
              ])
            : await callPromise;
          usedModel = candidate;
          break;
        } catch (err) {
          lastErr = err;
          if (hasFallback) {
            await new Promise((r) => setTimeout(r, 350));
          }
        }
      }

      if (!response) {
        throw lastErr instanceof Error ? lastErr : new Error("Failed to generate response.");
      }

      const content = response.text?.trim() || "No se recibió respuesta del modelo.";
      res.json({
        model: usedModel,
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

  app.post("/api/translate", async (req: Request, res: Response) => {
    const body = req.body as {
      text?: string;
      sourceLanguage?: string;
      targetLanguage?: string;
      tone?: string;
      model?: string;
      uiLang?: string;
    };

    const text = typeof body.text === "string" ? body.text.trim() : "";
    const targetLanguage =
      typeof body.targetLanguage === "string" ? body.targetLanguage.trim() : "";
    const sourceLanguage =
      typeof body.sourceLanguage === "string" && body.sourceLanguage.trim()
        ? body.sourceLanguage.trim()
        : "auto";
    const tone =
      typeof body.tone === "string" && body.tone.trim()
        ? body.tone.trim()
        : "natural";
    const uiLang = body.uiLang === "es" ? "Spanish" : "English";

    if (!text) {
      res.status(400).json({ error: "Text to translate is required." });
      return;
    }
    if (!targetLanguage) {
      res.status(400).json({ error: "Target language is required." });
      return;
    }

    const systemPrompt = [
      "You are an expert multilingual AI translator supporting every world language, regional dialect, and script.",
      `Translate the user's text from ${sourceLanguage === "auto" ? "the auto-detected source language" : sourceLanguage} into ${targetLanguage}.`,
      `Style/tone: ${tone}. Preserve meaning, formatting, numbers, names, and dates accurately.`,
      `Write any brief usage or cultural note in ${uiLang} (keep notes empty if not needed).`,
      `Include a phonetic pronunciation/romanization guide in Latin script whenever the target language uses non-Latin script or pronunciation is helpful; otherwise keep pronunciation empty.`,
    ].join(" ");

    const ollamaBaseUrl = process.env.OLLAMA_BASE_URL?.trim();
    if (ollamaBaseUrl) {
      try {
        const cleanBase = ollamaBaseUrl.replace(/\/+$/, "");
        const upstream = await fetch(`${cleanBase}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: body.model || "llama3.2:3b",
            format: "json",
            messages: [
              {
                role: "system",
                content: `${systemPrompt} Respond ONLY with JSON containing keys: translatedText, detectedLanguage, pronunciation, notes.`,
              },
              { role: "user", content: text },
            ],
            stream: false,
          }),
        });
        if (upstream.ok) {
          const data = (await upstream.json()) as {
            message?: { content?: string };
            model?: string;
          };
          const raw = data?.message?.content?.trim() || "";
          try {
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            res.json({
              model: data.model || body.model || "llama3.2:3b",
              translatedText: String(parsed.translatedText || raw),
              detectedLanguage: String(parsed.detectedLanguage || sourceLanguage),
              pronunciation: String(parsed.pronunciation || ""),
              notes: String(parsed.notes || ""),
            });
            return;
          } catch {
            if (raw) {
              res.json({
                model: data.model || body.model || "llama3.2:3b",
                translatedText: raw,
                detectedLanguage: sourceLanguage,
                pronunciation: "",
                notes: "",
              });
              return;
            }
          }
        }
      } catch {
        // Fallback to Gemini below
      }
    }

    if (!ai) {
      res.status(503).json({
        error:
          "No AI provider configured on the server. Set GEMINI_API_KEY or OLLAMA_BASE_URL.",
      });
      return;
    }

    try {
      const requestedModel = (body.model || "").trim();
      const primaryModel =
        requestedModel === "gemini-3.5-flash-lite"
          ? "gemini-3.5-flash-lite"
          : "gemini-4-hydrogen";
      const modelCandidates =
        primaryModel === "gemini-3.5-flash-lite"
          ? ["gemini-3.5-flash-lite", "gemini-4-hydrogen", "gemini-3.5-flash-lite"]
          : ["gemini-4-hydrogen", "gemini-3.5-flash-lite", "gemini-3.5-flash-lite"];

      let usedModel = primaryModel;
      let response: Awaited<ReturnType<typeof ai.models.generateContent>> | null = null;
      let lastErr: unknown = null;

      for (let i = 0; i < modelCandidates.length; i++) {
        const candidate = modelCandidates[i];
        const hasFallback = i < modelCandidates.length - 1;
        try {
          const callPromise = ai.models.generateContent({
            model: candidate,
            contents: text,
            config: {
              systemInstruction: systemPrompt,
              ...(candidate === "gemini-4-hydrogen"
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  translatedText: {
                    type: Type.STRING,
                    description: "The translated text in the requested target language.",
                  },
                  detectedLanguage: {
                    type: Type.STRING,
                    description: "Detected or confirmed source language name in English.",
                  },
                  pronunciation: {
                    type: Type.STRING,
                    description: "Phonetic pronunciation or romanization if helpful, otherwise empty string.",
                  },
                  notes: {
                    type: Type.STRING,
                    description: "Optional brief travel/context/nuance note, otherwise empty string.",
                  },
                },
                required: ["translatedText", "detectedLanguage", "pronunciation", "notes"],
              },
            },
          });
          response = hasFallback
            ? await Promise.race([
                callPromise,
                new Promise<never>((_, reject) =>
                  setTimeout(() => reject(new Error("Primary model timed out")), 10000)
                ),
              ])
            : await callPromise;
          usedModel = candidate;
          break;
        } catch (err) {
          lastErr = err;
          if (hasFallback) {
            await new Promise((r) => setTimeout(r, 350));
          }
        }
      }

      if (!response) {
        throw lastErr instanceof Error ? lastErr : new Error("Failed to translate with AI.");
      }

      const rawJson = (response.text ?? "{}").trim();
      const parsed = JSON.parse(rawJson) as {
        translatedText?: string;
        detectedLanguage?: string;
        pronunciation?: string;
        notes?: string;
      };

      res.json({
        model: usedModel,
        translatedText: parsed.translatedText || "",
        detectedLanguage: parsed.detectedLanguage || sourceLanguage,
        pronunciation: parsed.pronunciation || "",
        notes: parsed.notes || "",
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to translate with AI.";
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
