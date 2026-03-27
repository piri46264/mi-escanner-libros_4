import { GoogleGenAI, Type } from "@google/genai";
import { OCRResult } from "../types";

let aiInstance: GoogleGenAI | null = null;

function getAIInstance() {
  if (!aiInstance) {
    const apiKey = import.meta.env.VITE_GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("Falta la VITE_GEMINI_API_KEY. Por favor, configúrala en los ajustes de Vercel (Environment Variables).");
    }
    aiInstance = new GoogleGenAI({ apiKey });
  }
  return aiInstance;
}

export async function extractBookData(base64Image: string, retries = 5, delay = 2000): Promise<OCRResult> {
  const model = "gemini-3-flash-preview";
  
  try {
    const ai = getAIInstance();
    const response = await ai.models.generateContent({
      model,
      contents: [
        {
          parts: [
            {
              text: "Extract: title, author. JSON only.",
            },
            {
              inlineData: {
                data: base64Image.split(",")[1],
                mimeType: "image/jpeg",
              },
            },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            author: { type: Type.STRING },
          },
          required: ["title", "author"],
        },
      },
    });

    const text = response.text;
    if (!text) throw new Error("No response from AI");
    
    return JSON.parse(text) as OCRResult;
  } catch (error: any) {
    // Check if it's a rate limit error (429) or quota error
    const errorMessage = error?.message?.toLowerCase() || "";
    const isRateLimit = error?.status === 429 || 
                        errorMessage.includes("429") || 
                        errorMessage.includes("resource_exhausted") ||
                        errorMessage.includes("quota") ||
                        errorMessage.includes("exceeded");

    if (isRateLimit || errorMessage.includes("500") || errorMessage.includes("failed to fetch") || errorMessage.includes("xhr error")) {
      if (retries > 0) {
        const backoffDelay = delay + Math.random() * 1500; // Add some jitter
        console.warn(`Gemini API error (${errorMessage.includes("429") ? "Rate Limit" : "Server/Network"}). Retrying in ${Math.round(backoffDelay)}ms... (${retries} retries left)`);
        await new Promise(resolve => setTimeout(resolve, backoffDelay));
        return extractBookData(base64Image, retries - 1, delay * 2);
      }
    }
    
    if (isRateLimit) {
      throw new Error("Límite de la IA alcanzado. Por favor, espera unos minutos antes de intentar de nuevo.");
    }
    throw error;
  }
}
