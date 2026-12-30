import { NextRequest, NextResponse } from 'next/server';
import { buildSystemPromptForProduct } from '@/lib/ai/descriptionTemplates';

async function fetchProductPageText(url: string): Promise<string> {
  if (!url || !/^https?:\/\//i.test(url)) return '';
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(3500),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; ProductDescriptionBot/1.0)',
      },
    });
    if (!res.ok) return '';
    const html = await res.text();
    const cleaned = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return cleaned.slice(0, 3500);
  } catch {
    return '';
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const {
      id,
      title,
      name,
      variant_or_flavor,
      features,
      keywords,
      vendor,
      product_url,
      source_url,
      shopify_product_url,
      live_url,
      existing_description,
      descriptionHtml,
      notes,
    } = body;

    const productName = title || name || id || 'Product';
    const resolvedUrl = product_url || live_url || source_url || shopify_product_url || '';
    const { detectedType, systemPrompt } = buildSystemPromptForProduct(
      productName,
      resolvedUrl,
      variant_or_flavor
    );

    const fetchedPageText = await fetchProductPageText(resolvedUrl);

    const payload = {
      title: productName,
      name: productName,
      product_url: resolvedUrl,
      variant_or_flavor: variant_or_flavor || '',
      features: Array.isArray(features) ? features : [],
      keywords: Array.isArray(keywords) ? keywords : (body.tags || []),
      vendor: vendor || '',
      existing_description: existing_description || descriptionHtml || '',
      notes: notes || '',
      ...(fetchedPageText ? { fetched_page_text: fetchedPageText } : {}),
    };

    // 1. Try FastAPI Python backend (http://localhost:8000)
    try {
      const fastApiRes = await fetch('http://127.0.0.1:8000/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, system_prompt: systemPrompt }),
        signal: AbortSignal.timeout(15000),
      });

      if (fastApiRes.ok) {
        const data = await fastApiRes.json();
        if (data.text) {
          return NextResponse.json({
            success: true,
            source: 'fastapi',
            detectedType,
            model: data.model || 'openai/gpt-oss-20b',
            text: data.text,
          });
        }
      }
    } catch {
      // FastAPI not running or timed out -> Fallback to direct Groq API
    }

    // 2. Direct Groq API fallback using root GROQ_API_KEY
    const groqApiKey = process.env.GROQ_API_KEY;
    if (!groqApiKey) {
      return NextResponse.json(
        { error: 'Neither FastAPI server (localhost:8000) nor GROQ_API_KEY in .env is reachable' },
        { status: 500 }
      );
    }

    const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${groqApiKey}`,
      },
      body: JSON.stringify({
        model: 'openai/gpt-oss-20b',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: JSON.stringify(payload) },
        ],
        max_completion_tokens: 6000,
        reasoning_effort: 'low',
      }),
    });

    if (!groqRes.ok) {
      const errorText = await groqRes.text();
      return NextResponse.json(
        { error: `Groq API error [${groqRes.status}]: ${errorText}` },
        { status: 502 }
      );
    }

    const groqData = await groqRes.json();
    const text = groqData.choices?.[0]?.message?.content?.trim();

    if (!text) {
      return NextResponse.json({ error: 'No text returned from model' }, { status: 502 });
    }

    return NextResponse.json({
      success: true,
      source: 'groq-direct',
      detectedType,
      model: 'openai/gpt-oss-20b',
      text,
    });
  } catch (error: any) {
    console.error('Error generating AI description:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to generate product description' },
      { status: 500 }
    );
  }
}
