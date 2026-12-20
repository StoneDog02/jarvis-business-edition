// The stand-in brain's written jobs (test mode and the automated tests): made-up but sensible
// answers worked out from the material it is sent, so every Business Edition screen can be tried
// without a key and without spending anything. Never used with a real key.

function allText(content) {
  if (typeof content === 'string') return content;
  return (content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
}

function aboutFrom(text) {
  const lines = text.split('\n').map((l) => l.replace(/^-\s*/, '').trim()).filter(Boolean)
    .filter((l) => !/^(Web page|Document|Business|<\/?material>|Write the JSON)/.test(l));
  const pick = (re, n = 8) => [...new Set(lines.filter((l) => re.test(l)))].slice(0, n).map((l) => `- ${l}`).join('\n');
  return {
    summary: lines.slice(0, 2).join(' ').slice(0, 300),
    services: pick(/servic|repair|install|fit|clean|design|consult|lesson|treatment/i),
    prices: pick(/[£$€]\s?\d/),
    hours: pick(/\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b.*\d|open/i, 7),
    team: pick(/\b(founder|owner|manager|director|engineer|stylist|team)\b/i, 6),
    contact: pick(/@|\b0\d{3,}|\+\d{6,}|phone|call us|email/i, 4),
    tone: 'Friendly and plain. Talks to customers directly ("you"), keeps sentences short, and avoids jargon.',
  };
}

/** Answers a Business Edition written job like Claude would, from the stand-in's simple rules. */
export async function fakeComplete({ task, content }) {
  const text = allText(content);
  if (task === 'about') return { text: JSON.stringify(aboutFrom(text)), model: 'fake', usage: {} };
  if (task === 'leads') {
    // Every email whose words sound like a customer asking for something is an enquiry.
    const ids = [...text.matchAll(/<email id="([^"]+)"[^>]*>([\s\S]*?)<\/email>/g)]
      .filter(([, , body]) => /quote|price|how much|availability|available|book|enquiry|inquiry|interested|could you|can you|contact form|new submission/i.test(body)
        && !/unsubscribe|newsletter|receipt|invoice paid|order confirmation/i.test(body))
      .map(([, id, body]) => ({ id, what: (/Subject: (.*)/.exec(body)?.[1] || 'An enquiry').slice(0, 80), urgent: /urgent|asap|today|emergency/i.test(body) }));
    return { text: JSON.stringify({ enquiries: ids }), model: 'fake', usage: {} };
  }
  if (task === 'lead-reply') {
    const name = /Customer name: (.*)/.exec(text)?.[1]?.trim() || 'there';
    const owner = /Sign as: (.*)/.exec(text)?.[1]?.trim() || '';
    const price = /(- [^\n]*[£$€]\s?\d[^\n]*)/.exec(text)?.[1]?.replace(/^- /, '') || '';
    const body = `Hi ${name.split(' ')[0]},\n\nThanks for getting in touch. ${price ? `As a guide, ${price.charAt(0).toLowerCase()}${price.slice(1)}. ` : ''}I'd be happy to help: when would suit you for a quick call?\n\nBest wishes,\n${owner}`.trim();
    return { text: body, model: 'fake', usage: {} };
  }
  if (task === 'quote') {
    const customer = /Customer: (.*)/.exec(text)?.[1]?.trim() || 'Customer';
    const job = /Job: (.*)/.exec(text)?.[1]?.trim() || 'the work discussed';
    const prices = [...text.matchAll(/- ([^\n]*?)[:–-]\s*([£$€])\s?(\d+(?:\.\d\d)?)/g)].slice(0, 3);
    const lines = prices.length ? prices.map((m) => ({ item: m[1].trim(), qty: 1, price: Number(m[3]) })) : [{ item: job, qty: 1, price: 0 }];
    return {
      text: JSON.stringify({ title: `Quote for ${customer}`, intro: `Thank you for asking us to quote for ${job}.`, lines, notes: 'Valid for 30 days.', missing: prices.length ? [] : ['A price for this job'] }),
      model: 'fake', usage: {},
    };
  }
  return { text: '', model: 'fake', usage: {} };
}
