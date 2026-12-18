// Emails all forum members when a new post or reply is saved.
// Wire in server.js: app.post('/api/forum-notify', createForumNotifyHandler({ supabase, resend }));
const FROM = 'LogiKarlskoga <noreply@logikarlskoga.se>';
const SITE = 'https://www.logikarlskoga.se';
const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const paras = (s) => esc(s).split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');

function createForumNotifyHandler({ supabase, resend }) {
  return async function forumNotify(req, res) {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    if (!token) return res.status(401).json({ error: 'Logga in' });
    const { post_id: postId, comment_id: commentId } = req.body || {};
    if (typeof postId !== 'string' || (commentId != null && typeof commentId !== 'string')) return res.status(400).json({ error: 'Ogiltig begäran' });
    try {
      const { data: auth, error: authError } = await supabase.auth.getUser(token);
      if (authError || !auth?.user) return res.status(401).json({ error: 'Inloggningen är ogiltig' });
      if (!commentId) return await notifyNewPost({ supabase, resend, auth, postId, res });
      // Only the comment's own author can trigger the notice.
      const { data: comment } = await supabase.from('forum_comments')
        .select('id, post_id, author_id, body').eq('id', commentId).maybeSingle();
      if (!comment || comment.post_id !== postId || comment.author_id !== auth.user.id) {
        return res.status(403).json({ error: 'Ej behörig' });
      }
      const { data: post } = await supabase.from('forum_posts').select('id, title').eq('id', postId).maybeSingle();
      if (!post) return res.status(404).json({ error: 'Inlägget finns inte' });
      const { emails, who } = await getForumRecipients(supabase, auth.user.email);
      let sent = 0; let failed = 0;
      for (const email of emails) {
        const { error } = await resend.emails.send({
          from: FROM, to: email,
          subject: `Nytt svar: ${post.title}`,
          html: `<div style="font-family:Arial,sans-serif;max-width:600px">
            <p><strong>${esc(who)}</strong> har svarat i diskussionen <strong>${esc(post.title)}</strong> i LogiKarlskogas medlemsforum:</p>
            <div style="border-left:3px solid #3B4760;padding-left:12px;color:#333">${paras(comment.body)}</div>
            <p><a href="${SITE}/forum">Läs diskussionen i forumet</a></p>
            <p style="color:#666;font-size:12px">Du får detta mejl för att du är medlem i LogiKarlskogas medlemsforum.</p>
            <p>Med vänliga hälsningar,<br>LogiKarlskoga</p></div>`,
        });
        if (error) failed++; else sent++;
      }
      return res.json({ sent, failed });
    } catch {
      return res.status(500).json({ error: 'Kunde inte skicka aviseringar' });
    }
  };
}
const announced = new Set();
// Both posts and comments use the same membership and contact exclusions.
async function getForumRecipients(supabase, authorEmail) {
  const results = await Promise.all([
    supabase.from('users').select('name, email, invitation_accepted').eq('invitation_accepted', true),
    supabase.from('municipal_contacts').select('email'),
    supabase.from('other_contacts').select('email'),
  ]);
  if (results.some((r) => r.error)) throw new Error('Kunde inte läsa forummedlemmarna');
  const [users, mc, oc] = results.map((r) => r.data || []);
  const normalize = (email) => String(email || '').trim().toLowerCase();
  const blocked = new Set([...mc, ...oc].map((c) => normalize(c.email)));
  const who = users.find((u) => normalize(u.email) === normalize(authorEmail))?.name || 'En medlem';
  const emails = [...new Set(users.map((u) => normalize(u.email)))]
    .filter((e) => e.includes('@') && !e.endsWith('@karlskoga.se') && !blocked.has(e));
  return { emails, who };
}
// New post: email every forum member (accepted users, excluding municipal and other contacts), once per post.
async function notifyNewPost({ supabase, resend, auth, postId, res }) {
  const { data: post } = await supabase.from('forum_posts')
    .select('id, title, body, author_id, created_at').eq('id', postId).maybeSingle();
  if (!post) return res.status(404).json({ error: 'Inlägget finns inte' });
  const fresh = Date.now() - new Date(post.created_at).getTime() < 15 * 60 * 1000;
  if (post.author_id !== auth.user.id || !fresh || announced.has(postId)) return res.status(403).json({ error: 'Ej behörig' });
  announced.add(postId);
  const { emails, who } = await getForumRecipients(supabase, auth.user.email);
  let sent = 0; let failed = 0;
  for (const email of emails) {
    const { error } = await resend.emails.send({
      from: FROM, to: email,
      subject: `Nytt inlägg i forumet: ${post.title}`,
      html: `<div style="font-family:Arial,sans-serif;max-width:600px">
        <p><strong>${esc(who)}</strong> har startat en ny diskussion i LogiKarlskogas medlemsforum: <strong>${esc(post.title)}</strong></p>
        <div style="border-left:3px solid #3B4760;padding-left:12px;color:#333">${paras(post.body)}</div>
        <p><a href="${SITE}/forum">Läs och svara i forumet</a></p>
        <p style="color:#666;font-size:12px">Du får detta mejl för att du är medlem i LogiKarlskogas medlemsforum. Även nya kommentarer skickas till alla forummedlemmar.</p>
        <p>Med vänliga hälsningar,<br>LogiKarlskoga</p></div>`,
    });
    if (error) failed++; else sent++;
  }
  return res.json({ sent, failed });
}
module.exports = { createForumNotifyHandler };
