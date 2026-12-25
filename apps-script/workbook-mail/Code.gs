// Accept only a single-use delivery ticket. No recipient or text from the caller.
function doPost(e) {
  function reply(ok) {
    return ContentService.createTextOutput(JSON.stringify({ok: ok})).setMimeType(ContentService.MimeType.JSON);
  }
  try {
    const input = JSON.parse(e.postData.contents);
    if (input.probe === true) return reply(MailApp.getRemainingDailyQuota() > 0);
    if (!/^[0-9a-f-]{36}$/.test(input.ticket)) return reply(false);
    const res = UrlFetchApp.fetch('https://nkxfrjmutoqlcqxubctr.supabase.co/functions/v1/workbook-studio', {
      method: 'post', contentType: 'application/json', payload: '{}',
      headers: {'x-studio-delivery': input.ticket}, followRedirects: false, muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) return reply(false);
    const msg = JSON.parse(res.getContentText());
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(msg.to) || !/^Class 8 /.test(msg.subject) || !msg.body) return reply(false);
    MailApp.sendEmail({to: msg.to, subject: msg.subject, body: msg.body, name: 'D.T.K. Dutta Contest'});
    return reply(true);
  } catch (_) {
    return reply(false);
  }
}
