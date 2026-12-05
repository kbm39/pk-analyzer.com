import type { VercelRequest, VercelResponse } from '@vercel/node'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    console.error('Missing ANTHROPIC_API_KEY')
    return res.status(500).json({ error: 'Server missing ANTHROPIC_API_KEY' })
  }

  const { pdfBase64 } = req.body ?? {}
  if (typeof pdfBase64 !== 'string' || !pdfBase64.trim()) {
    return res.status(400).json({ error: 'Missing pdfBase64' })
  }

  console.log(`Received PDF base64 length: ${pdfBase64.length}`)

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 16000,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'document',
                source: { type: 'base64', media_type: 'application/pdf', data: pdfBase64 },
              },
              {
                type: 'text',
                text: `Extract every transaction from this bank statement and return ONLY a valid JSON array. Each item must have:
- "date": string in YYYY-MM-DD format
- "description": string (merchant/payee name)
- "amount": number (negative for debits/withdrawals, positive for credits/deposits)

Return ONLY the JSON array, no explanation. Example: [{"date":"2023-01-15","description":"WALMART","amount":-45.67}]`,
              },
            ],
          },
        ],
      }),
    })

    const data = await r.json() as any
    console.log('Anthropic response status:', r.status)

    if (!r.ok) {
      console.error('Anthropic error:', JSON.stringify(data))
      return res.status(502).json({ error: 'Anthropic API error', detail: data })
    }

    const raw = data.content?.[0]?.text ?? ''
    console.log('Claude response (first 200 chars):', raw.slice(0, 200))

    if (data.stop_reason === 'max_tokens') {
      console.warn('Claude response was cut off at max_tokens; keeping the complete rows')
    }

    const transactions = extractJsonArray(raw)
    if (!transactions) {
      console.log('No JSON array found in response')
      return res.status(200).json({ transactions: [], error: 'Claude did not return a transaction list for this PDF.' })
    }

    console.log(`Parsed ${transactions.length} transactions`)
    return res.status(200).json({ transactions })
  } catch (err) {
    console.error('Handler error:', String(err))
    return res.status(500).json({ error: String(err) })
  }
}

// Pulls the JSON array out of Claude's reply. Handles ```json fences and, if the
// reply was cut off partway, keeps every complete {...} row before the cut.
function extractJsonArray(raw: string): unknown[] | null {
  const text = raw.replace(/```(?:json)?/gi, '')
  const start = text.indexOf('[')
  if (start === -1) return null

  const end = text.lastIndexOf(']')
  if (end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1))
      if (Array.isArray(parsed)) return parsed
    } catch {
      // fall through to row-by-row recovery
    }
  }

  const rows: unknown[] = []
  for (const match of text.slice(start).matchAll(/\{[^{}]*\}/g)) {
    try {
      rows.push(JSON.parse(match[0]))
    } catch {
      // skip a broken row
    }
  }
  return rows.length > 0 ? rows : null
}
