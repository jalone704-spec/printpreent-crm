// ============================================================
//  PrintPreent CRM — OHO Chat → CRM Webhook (Vercel serverless)
//  วางไฟล์นี้ที่:  api/oho-crm-webhook.js
//
//  สถาปัตยกรรม:
//    LINE/FB/IG/เว็บ -> OHO Chat (inbox) -> ไฟล์นี้ -> Supabase
//    (OHO ยังถือ webhook ของ LINE OA ไว้ตามเดิม ไม่แตะ console ของ LINE)
//
//  ⚠️ ไฟล์ api/oho-reply.js (บอทเดิม) ยังทำงานคู่กันได้
//     ไฟล์นี้ทำหน้าที่ "บันทึกลง CRM" อย่างเดียว ไม่ตอบแชท
//
//  ENV ที่ต้องตั้งบน Vercel:
//    OHO_WEBHOOK_SECRET         (ตั้งเองให้ตรงกับที่กรอกใน OHO เพื่อกันคนยิงมั่ว)
//    OHO_API_TOKEN              (ถ้าจะดัน tag/note กลับเข้า OHO — ดูส่วนล่าง)
//    SUPABASE_URL
//    SUPABASE_SERVICE_ROLE_KEY
// ============================================================

import { createClient } from '@supabase/supabase-js';

const sb = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

// แปลงชื่อช่องทางของ OHO -> ป้ายที่เก็บใน CRM
const CHANNEL_MAP = {
  line: 'LINE OA',
  facebook: 'Facebook',
  messenger: 'Facebook',
  instagram: 'Instagram',
  webchat: 'Website',
  website: 'Website',
};

// ============================================================
//  === ปรับ mapping ตรงนี้ให้ตรงกับ payload จริงของ OHO ===
//  เทียบกับไฟล์ api/oho-reply.js เดิมที่ parse payload ของ OHO อยู่แล้ว
//  แล้วแก้ field ให้ตรง (ชื่อ field ด้านล่างเป็นค่าเริ่มต้นที่พบบ่อย)
// ============================================================
function parseOhoEvent(payload) {
  const contact = payload.contact || payload.customer || {};
  const message = payload.message || {};
  const channelRaw = (payload.channel || contact.channel || '').toLowerCase();

  return {
    ohoContactId: contact.id || contact._id || payload.contact_id,
    displayName:  contact.name || contact.display_name,
    pictureUrl:   contact.picture_url || contact.avatar,
    lineUserId:   contact.platform_user_id || contact.line_user_id || null,
    channel:      CHANNEL_MAP[channelRaw] || 'LINE OA',
    // ข้อความจากลูกค้า = 'in', จากเซลล์/บอท = 'out'
    direction:    (message.from === 'agent' || message.is_from_agent || message.sender_type === 'agent')
                    ? 'out' : 'in',
    text:         message.text || message.content || '',
    messageId:    message.id || message._id || null,
  };
}
// ============================================================

async function upsertCustomer(e) {
  const { data: existing } = await sb
    .from('customers')
    .select('id')
    .eq('oho_contact_id', e.ohoContactId)
    .maybeSingle();

  if (existing) {
    await sb.from('customers')
      .update({ last_contact: new Date().toISOString() })
      .eq('id', existing.id);
    return existing.id;
  }

  const { data: created, error } = await sb
    .from('customers')
    .insert({
      oho_contact_id: e.ohoContactId,
      line_user_id:   e.lineUserId,
      display_name:   e.displayName || null,
      picture_url:    e.pictureUrl || null,
      source_channel: e.channel,
      lifecycle:      'new',
      first_seen:     new Date().toISOString(),
      last_contact:   new Date().toISOString(),
    })
    .select('id')
    .single();
  if (error) throw error;
  return created.id;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'method not allowed' });
  }
  // กันคนยิงมั่ว: OHO ต้องส่ง secret ที่เราตั้งไว้มาด้วย
  const secret = req.headers['x-oho-secret'] || req.query.secret;
  if (secret !== process.env.OHO_WEBHOOK_SECRET) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  // ตอบ 200 ให้ OHO เร็วที่สุด
  res.status(200).json({ ok: true });

  try {
    const e = parseOhoEvent(req.body || {});
    if (!e.ohoContactId) return;

    const customerId = await upsertCustomer(e);

    if (e.text) {
      await sb.from('interactions').insert({
        customer_id: customerId,
        channel: e.channel,
        direction: e.direction,
        body: e.text,
        line_message_id: e.messageId, // unique -> กันบันทึกซ้ำ
      });
    }
  } catch (err) {
    console.error('oho-crm-webhook error:', err); // ดู log ใน Vercel
  }
}

// ============================================================
//  (ขั้นต่อไป) ดัน CRM context กลับเข้า OHO ให้เซลล์เห็นในแชท
//  เช่น ติด tag "ลูกค้าเก่า" หรือ note มูลค่าดีล ผ่าน OHO API
//  ต้องยืนยัน endpoint จริงจาก api.oho.chat + ใช้ OHO_API_TOKEN
// ------------------------------------------------------------
// async function pushTagToOho(ohoContactId, tag) {
//   await fetch(`https://api.oho.chat/v2/contacts/${ohoContactId}/tags`, {
//     method: 'POST',
//     headers: {
//       'Authorization': `Bearer ${process.env.OHO_API_TOKEN}`,
//       'Content-Type': 'application/json',
//     },
//     body: JSON.stringify({ tags: [tag] }),
//   });
// }
// ============================================================
