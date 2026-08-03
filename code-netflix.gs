// ============================================================
// Netflix Code Forwarding Bot — Google Apps Script
// Tự động trích xuất mã đăng nhập Netflix từ Gmail
// và gửi đến Telegram group/cá nhân
// ============================================================

// --- CẤU HÌNH ---
// Dùng Script Properties để bảo mật (File > Project Properties > Script Properties)
// Keys cần tạo: BOT_TOKEN, CHAT_IDS
// CHAT_IDS format: "id1,id2,id3" (phân cách bằng dấu phẩy)

function getConfig_() {
  var props = PropertiesService.getScriptProperties();
  return {
    BOT_TOKEN: props.getProperty('BOT_TOKEN') || '',
    CHAT_IDS: (props.getProperty('CHAT_IDS') || '').split(',').map(function(id) { return id.trim(); }).filter(Boolean),
    SENT_CODES_KEY: 'SENT_CODES' // Key để lưu mã đã gửi (anti-duplicate)
  };
}

// ============================================================
// HÀM CHÍNH — Chạy bằng trigger mỗi 1 phút
// ============================================================
function forwardNetflixToTelegram() {
  var config = getConfig_();

  if (!config.BOT_TOKEN || config.CHAT_IDS.length === 0) {
    Logger.log('❌ Thiếu BOT_TOKEN hoặc CHAT_IDS. Vào File > Project Properties > Script Properties để cấu hình.');
    return;
  }

  // Bộ lọc: email xác thực Netflix (cả mã thường lẫn mã truy cập tạm thời)
  // "tạm thời" cũng chứa "mã" trong tiêu đề nên query này bắt được cả hai loại
  var query = 'from:info@account.netflix.com subject:(mã OR code OR "tạm thời" OR temporary) is:unread';
  var threads = GmailApp.search(query, 0, 5); // Giới hạn 5 threads để tối ưu quota

  if (threads.length === 0) {
    return; // Không có email mới → thoát nhanh, tiết kiệm quota
  }

  var sentCodes = getSentCodes_();

  threads.forEach(function(thread) {
    var messages = thread.getMessages();
    messages.forEach(function(message) {
      if (!message.isUnread()) return;

      // ── Loại 1: Mã truy cập tạm thời (kiểm tra TRƯỚC để tránh xung đột với regex số) ──
      if (isTempAccessEmail_(message)) {
        var dedupKey = 'tmp_' + message.getId();

        if (sentCodes[dedupKey]) {
          message.markRead();
          Logger.log('⏭️ Temp access link đã gửi trước đó, bỏ qua.');
          return;
        }

        var link    = extractTempAccessLink_(message);
        var devInfo = extractDeviceInfo_(message);

        if (!link) {
          Logger.log('⚠️ Email tạm thời nhưng không tìm được link "Nhận mã".');
          return; // Không markRead — để user tự xử lý
        }

        var success = sendTempAccessToTelegram_(config, link, devInfo, message.getDate());
        if (success) {
          message.markRead();
          sentCodes[dedupKey] = new Date().toISOString();
          saveSentCodes_(sentCodes);
          Logger.log('✅ Đã gửi temp access link.');
        } else {
          Logger.log('⚠️ Gửi Telegram thất bại, sẽ thử lại lần sau.');
        }
        return;
      }

      // ── Loại 2: Mã xác thực số thông thường ──
      var code = extractCode_(message);

      if (code && !sentCodes[code]) {
        var success = sendToTelegram_(config, code, message.getDate());
        if (success) {
          message.markRead();
          sentCodes[code] = new Date().toISOString();
          saveSentCodes_(sentCodes);
          Logger.log('✅ Đã gửi mã: ' + code);
        } else {
          Logger.log('⚠️ Gửi Telegram thất bại, sẽ thử lại lần sau.');
        }
      } else if (code && sentCodes[code]) {
        // Mã đã gửi rồi → chỉ đánh dấu đã đọc
        message.markRead();
        Logger.log('⏭️ Mã ' + code + ' đã gửi trước đó, bỏ qua.');
      } else {
        // Email Netflix nhưng không chứa mã (quảng cáo, thông báo khác)
        // Không đánh dấu đã đọc — để user tự xử lý
        Logger.log('ℹ️ Email Netflix không chứa mã xác thực.');
      }
    });
  });

  // Dọn mã cũ hơn 1 giờ (tránh lưu vĩnh viễn)
  cleanOldCodes_(sentCodes);
}

// ============================================================
// TRÍCH XUẤT MÃ TỪ EMAIL
// ============================================================
function extractCode_(message) {
  var body = message.getPlainBody();

  // Netflix code có thể ở dạng:
  // - "0500" (4 chữ số liền)
  // - "0 5 0 0" (4 chữ số cách nhau)
  // - "050012" (6 chữ số - phòng trường hợp Netflix đổi format)

  // Thử tìm mã có khoảng trắng trước (ví dụ: "0 5 0 0")
  var spacedMatch = body.match(/(?:^|\n)\s*(\d\s+\d\s+\d\s+\d(?:\s+\d)*)\s*(?:\n|$)/m);
  if (spacedMatch) {
    return spacedMatch[1].replace(/\s+/g, ''); // Xóa khoảng trắng → "0500"
  }

  // Thử tìm mã liền sau từ "mã" hoặc "code" (giới hạn khoảng cách và bắt buộc đứng độc lập)
  var contextMatch = body.match(/(?:mã|code|verify|xác thực)[^\d]{0,50}?\b(\d{4,8})\b/i);
  if (contextMatch) {
    return contextMatch[1];
  }

  // Fallback: tìm chuỗi 4-8 chữ số đứng riêng trên 1 dòng
  var lineMatch = body.match(/(?:^|\n)\s*(\d{4,8})\s*(?:\n|$)/m);
  if (lineMatch) {
    return lineMatch[1];
  }

  return null;
}

// ============================================================
// PHÁT HIỆN EMAIL "MÃ TRUY CẬP TẠM THỜI"
// ============================================================
function isTempAccessEmail_(message) {
  var subject = message.getSubject() || '';
  var plain   = message.getPlainBody() || '';

  var subjectMatch = /tạm thời|temporary access/i.test(subject);
  var bodyMatch    = /tạm thời|nhận mã|temporary access/i.test(plain);

  return subjectMatch || bodyMatch;
}

// ============================================================
// TRÍCH XUẤT LINK "NHẬN MÃ" TỪ HTML EMAIL
// ============================================================
function extractTempAccessLink_(message) {
  var html = message.getBody(); // HTML body

  // Tìm href gắn với nút "Nhận mã" / "Get Code" / "temporary"
  // Chiến lược 1: href nằm trong thẻ <a> ngay trước hoặc chứa "nhận mã" / "get code"
  var btnMatch = html.match(
    /<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>[^<]*(?:nhận mã|get code|truy cập)[^<]*<\/a>/i
  );
  if (btnMatch) return btnMatch[1];

  // Chiến lược 2: href chứa domain Netflix với token dạng /login hoặc /your-account
  // Tìm trong vòng ~500 ký tự xung quanh từ "nhận mã" hoặc "get code" trong HTML
  var contextIdx = html.search(/nhận mã|get code|temporary/i);
  if (contextIdx !== -1) {
    var window = html.substring(Math.max(0, contextIdx - 300), contextIdx + 500);
    var windowMatch = window.match(/href="(https?:\/\/(?:[^"]*\.)?netflix\.com[^"]*)"/i);
    if (windowMatch) return windowMatch[1];
  }

  // Chiến lược 3: fallback — lấy link Netflix đầu tiên trong toàn bộ email
  var fallback = html.match(/href="(https?:\/\/(?:[^"]*\.)?netflix\.com\/[^"]*)"/i);
  if (fallback) return fallback[1];

  return null;
}

// ============================================================
// TRÍCH XUẤT THÔNG TIN NGƯỜI YÊU CẦU & THIẾT BỊ
// Format Netflix: "Được yêu cầu bởi [Tên] từ [Thiết bị] lúc..."
// Trả về object { requester: string|null, device: string|null }
// ============================================================
function extractDeviceInfo_(message) {
  var plain = message.getPlainBody() || '';

  var requester = null;
  var device = null;

  // Pattern chính (TV): "Được yêu cầu bởi Manh từ Apple - iPhone lúc..."
  var mainMatch = plain.match(
    /(?:được yêu cầu bởi|requested by)\s+([^\n]{1,40})\s+(?:từ|from)\s+([^\n]{3,60})\s+(?:lúc|at)/i
  );
  if (mainMatch) {
    requester = mainMatch[1].trim();
    device    = mainMatch[2].trim();
    return { requester: requester, device: device };
  }

  // Fallback: chỉ lấy thiết bị nếu không parse được đầy đủ
  var deviceMatch = plain.match(/(?:từ thiết bị|thiết bị|device)[:\s]+([^\n]{3,60})/i);
  if (deviceMatch) device = deviceMatch[1].trim();

  return { requester: requester, device: device };
}

// ============================================================
// QUÉT BẢO MẬT URL — Chống gửi link độc hại vào Telegram
// ============================================================

// Danh sách domain hợp lệ của Netflix
var NETFLIX_SAFE_DOMAINS = [
  'netflix.com',
  'www.netflix.com',
  'account.netflix.com',
  'help.netflix.com'
];

/**
 * Quét URL qua nhiều lớp bảo mật:
 *   1. Kiểm tra domain whitelist Netflix
 *   2. Theo dõi redirect chain — domain cuối cũng phải thuộc Netflix
 *   3. Google Safe Browsing Lookup API (nếu có API key)
 *
 * @param {string} url - URL cần quét
 * @returns {{ safe: boolean, reason: string }}
 */
function scanUrlSecurity_(url) {
  // ── Lớp 1: Domain whitelist ──
  var domainCheck = checkDomainWhitelist_(url);
  if (!domainCheck.safe) {
    return domainCheck;
  }

  // ── Lớp 2: Theo dõi redirect chain ──
  var redirectCheck = checkRedirectChain_(url);
  if (!redirectCheck.safe) {
    return redirectCheck;
  }

  // ── Lớp 3: Google Safe Browsing API (nếu có key) ──
  var safeBrowsingCheck = checkSafeBrowsing_(url);
  if (!safeBrowsingCheck.safe) {
    return safeBrowsingCheck;
  }

  return { safe: true, reason: 'OK' };
}

/**
 * Kiểm tra domain có nằm trong whitelist Netflix không.
 */
function checkDomainWhitelist_(url) {
  try {
    var match = url.match(/^https?:\/\/([^\/\?#]+)/i);
    if (!match) {
      return { safe: false, reason: 'URL không hợp lệ: ' + url };
    }

    var hostname = match[1].toLowerCase();

    var isNetflix = NETFLIX_SAFE_DOMAINS.some(function(domain) {
      return hostname === domain || hostname.endsWith('.' + domain);
    });

    if (!isNetflix) {
      return { safe: false, reason: 'Domain không thuộc Netflix: ' + hostname };
    }

    return { safe: true, reason: 'Domain hợp lệ' };
  } catch (e) {
    return { safe: false, reason: 'Lỗi parse URL: ' + e.message };
  }
}

/**
 * Theo dõi redirect chain (tối đa 5 bước).
 * Domain cuối cùng phải vẫn thuộc Netflix.
 */
function checkRedirectChain_(url) {
  var MAX_REDIRECTS = 5;
  var currentUrl = url;

  for (var i = 0; i < MAX_REDIRECTS; i++) {
    try {
      var response = UrlFetchApp.fetch(currentUrl, {
        followRedirects: false,
        muteHttpExceptions: true,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; NetflixBot/1.0)' }
      });

      var code = response.getResponseCode();

      // Không phải redirect → đã đến đích
      if (code < 300 || code >= 400) {
        break;
      }

      // Lấy URL redirect
      var location = response.getHeaders()['Location'] || response.getHeaders()['location'];
      if (!location) break;

      // Resolve relative URL
      if (location.indexOf('http') !== 0) {
        var base = currentUrl.match(/^(https?:\/\/[^\/]+)/i);
        location = base ? base[1] + location : location;
      }

      currentUrl = location;
    } catch (e) {
      // Nếu fetch lỗi (timeout, DNS fail) → coi như không an toàn
      return { safe: false, reason: 'Redirect check lỗi: ' + e.message };
    }
  }

  // Kiểm tra domain cuối cùng
  var finalCheck = checkDomainWhitelist_(currentUrl);
  if (!finalCheck.safe) {
    return { safe: false, reason: 'Redirect đến domain lạ: ' + currentUrl };
  }

  return { safe: true, reason: 'Redirect chain hợp lệ' };
}

/**
 * Google Safe Browsing Lookup API v4.
 * Cần key SAFE_BROWSING_API_KEY trong Script Properties.
 * Nếu không có key → bỏ qua bước này (vẫn an toàn nhờ 2 lớp trước).
 */
function checkSafeBrowsing_(url) {
  var apiKey = PropertiesService.getScriptProperties().getProperty('SAFE_BROWSING_API_KEY');

  // Không có key → skip, dựa vào 2 lớp trước
  if (!apiKey) {
    return { safe: true, reason: 'Safe Browsing API key chưa cấu hình — bỏ qua' };
  }

  try {
    var endpoint = 'https://safebrowsing.googleapis.com/v4/threatMatches:find?key=' + apiKey;
    var payload = {
      client: { clientId: 'netflix-code-bot', clientVersion: '1.0' },
      threatInfo: {
        threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION'],
        platformTypes: ['ANY_PLATFORM'],
        threatEntryTypes: ['URL'],
        threatEntries: [{ url: url }]
      }
    };

    var response = UrlFetchApp.fetch(endpoint, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });

    var result = JSON.parse(response.getContentText());

    if (result.matches && result.matches.length > 0) {
      var threatType = result.matches[0].threatType || 'UNKNOWN';
      return { safe: false, reason: 'Google Safe Browsing: ' + threatType };
    }

    return { safe: true, reason: 'Google Safe Browsing: clean' };
  } catch (e) {
    // API lỗi → log nhưng không block (graceful degradation)
    Logger.log('⚠️ Safe Browsing API error: ' + e.message);
    return { safe: true, reason: 'Safe Browsing API lỗi — bỏ qua' };
  }
}

// ============================================================
// GỬI TELEGRAM — MÃ TRUY CẬP TẠM THỜI (CÓ QUÉT BẢO MẬT)
// ============================================================
function sendTempAccessToTelegram_(config, link, devInfo, emailDate) {
  // ── Quét bảo mật URL trước khi gửi ──
  var scanResult = scanUrlSecurity_(link);

  if (!scanResult.safe) {
    Logger.log('🚨 CHẶN URL ĐỘC HẠI: ' + link + ' — Lý do: ' + scanResult.reason);

    // Gửi cảnh báo cho admin thay vì gửi link
    sendSecurityAlert_(config, link, scanResult.reason, emailDate);
    return true; // Trả true để markRead — tránh gửi lại liên tục
  }

  Logger.log('🔒 URL đã quét an toàn: ' + scanResult.reason);

  var formattedTime = Utilities.formatDate(emailDate, Session.getScriptTimeZone(), 'HH:mm dd/MM/yyyy');

  // Tính thời gian hết hạn (link có hiệu lực 15 phút theo email Netflix)
  var expireDate = new Date(emailDate.getTime() + 15 * 60 * 1000);
  var formattedExpire = Utilities.formatDate(expireDate, Session.getScriptTimeZone(), 'HH:mm');

  var text = '⚠️ <b>Netflix — Mã truy cập tạm thời</b>\n\n'
    + '📌 Đây là mã tạm thời, cần truy cập link để lấy mã.\n'
    + '⏰ Nhận lúc: ' + formattedTime + '\n'
    + '⚠️ Link có thể hết hạn lúc: ~' + formattedExpire + '\n\n'
    + '👇 Bấm vào link bên dưới để nhận mã:\n'
    + '<a href="' + escapeHtml_(link) + '">🔗 Nhận mã truy cập tạm thời</a>\n\n'
    + '🔒 Link đã được quét bảo mật.';

  // Hiển thị người yêu cầu và thiết bị
  if (devInfo && (devInfo.requester || devInfo.device)) {
    if (devInfo.requester && devInfo.device) {
      text += '\n👤 Được yêu cầu bởi: ' + escapeHtml_(devInfo.requester);
      text += '\n📱 Thiết bị: ' + escapeHtml_(devInfo.device);
    } else if (devInfo.device) {
      text += '\n📱 Thiết bị: ' + escapeHtml_(devInfo.device);
    } else if (devInfo.requester) {
      text += '\n👤 Được yêu cầu bởi: ' + escapeHtml_(devInfo.requester);
    }
  }

  var allSuccess = true;

  config.CHAT_IDS.forEach(function(chatId) {
    try {
      var url = 'https://api.telegram.org/bot' + config.BOT_TOKEN + '/sendMessage';
      var response = UrlFetchApp.fetch(url, {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({
          chat_id: chatId,
          text: text,
          parse_mode: 'HTML',
          disable_web_page_preview: true  // Tránh preview link dài làm rác chat
        }),
        muteHttpExceptions: true
      });

      var result = JSON.parse(response.getContentText());
      if (!result.ok) {
        Logger.log('❌ Telegram error cho ' + chatId + ': ' + result.description);
        allSuccess = false;
      }
    } catch (e) {
      Logger.log('❌ Exception khi gửi cho ' + chatId + ': ' + e.message);
      allSuccess = false;
    }
  });

  return allSuccess;
}

/**
 * Gửi cảnh báo bảo mật khi phát hiện URL đáng ngờ.
 * Không gửi link thật — chỉ thông báo để admin kiểm tra email.
 */
function sendSecurityAlert_(config, blockedUrl, reason, emailDate) {
  var formattedTime = Utilities.formatDate(emailDate, Session.getScriptTimeZone(), 'HH:mm dd/MM/yyyy');

  // Che bớt URL để tránh user click nhầm
  var maskedUrl = blockedUrl.substring(0, Math.min(50, blockedUrl.length)) + '...';

  var text = '🚨 <b>CẢNH BÁO BẢO MẬT</b>\n\n'
    + '❌ Phát hiện URL đáng ngờ trong email Netflix!\n'
    + '⏰ Email nhận lúc: ' + formattedTime + '\n'
    + '🔍 Lý do chặn: ' + escapeHtml_(reason) + '\n'
    + '🔗 URL (đã che): <code>' + escapeHtml_(maskedUrl) + '</code>\n\n'
    + '👉 Vui lòng kiểm tra email gốc trong Gmail.';

  config.CHAT_IDS.forEach(function(chatId) {
    try {
      UrlFetchApp.fetch('https://api.telegram.org/bot' + config.BOT_TOKEN + '/sendMessage', {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({
          chat_id: chatId,
          text: text,
          parse_mode: 'HTML',
          disable_web_page_preview: true
        }),
        muteHttpExceptions: true
      });
    } catch (e) {
      Logger.log('❌ Security alert error: ' + e.message);
    }
  });
}

/**
 * Escape HTML entities để tránh injection trong Telegram message.
 */
function escapeHtml_(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ============================================================
// GỬI TELEGRAM — MÃ SỐ THÔNG THƯỜNG
// ============================================================
function sendToTelegram_(config, code, emailDate) {
  var formattedTime = Utilities.formatDate(emailDate, Session.getScriptTimeZone(), 'HH:mm dd/MM/yyyy');

  // Tính thời gian hết hạn (15 phút sau email)
  var expireDate = new Date(emailDate.getTime() + 15 * 60 * 1000);
  var formattedExpire = Utilities.formatDate(expireDate, Session.getScriptTimeZone(), 'HH:mm');

  // Format mã đẹp với khoảng trắng
  var displayCode = code.split('').join(' ');

  var text = '🔴 <b>Netflix Login Code</b>\n\n'
    + '📌 Mã: <code>' + displayCode + '</code>\n'
    + '⏰ Nhận lúc: ' + formattedTime + '\n'
    + '⚠️ Hết hạn lúc: ~' + formattedExpire + ' (15 phút)\n\n'
    + '👉 Nhập mã trên thiết bị để đăng nhập Netflix.';

  var allSuccess = true;

  // Gửi đến tất cả CHAT_IDS
  config.CHAT_IDS.forEach(function(chatId) {
    try {
      var url = 'https://api.telegram.org/bot' + config.BOT_TOKEN + '/sendMessage';
      var response = UrlFetchApp.fetch(url, {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({
          chat_id: chatId,
          text: text,
          parse_mode: 'HTML'
        }),
        muteHttpExceptions: true
      });

      var result = JSON.parse(response.getContentText());
      if (!result.ok) {
        Logger.log('❌ Telegram error cho ' + chatId + ': ' + result.description);
        allSuccess = false;
      }
    } catch (e) {
      Logger.log('❌ Exception khi gửi cho ' + chatId + ': ' + e.message);
      allSuccess = false;
    }
  });

  return allSuccess;
}

// ============================================================
// ANTI-DUPLICATE — Lưu mã đã gửi
// ============================================================
function getSentCodes_() {
  var props = PropertiesService.getScriptProperties();
  var raw = props.getProperty('SENT_CODES');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (e) {
    return {};
  }
}

function saveSentCodes_(codes) {
  PropertiesService.getScriptProperties().setProperty('SENT_CODES', JSON.stringify(codes));
}

function cleanOldCodes_(codes) {
  var now = new Date().getTime();
  var oneHour = 60 * 60 * 1000;
  var changed = false;

  Object.keys(codes).forEach(function(code) {
    if (now - new Date(codes[code]).getTime() > oneHour) {
      delete codes[code];
      changed = true;
    }
  });

  if (changed) {
    saveSentCodes_(codes);
  }
}

// ============================================================
// HEALTH CHECK — Kiểm tra bot hoạt động
// ============================================================
function testBot() {
  var config = getConfig_();

  if (!config.BOT_TOKEN || config.CHAT_IDS.length === 0) {
    Logger.log('❌ Chưa cấu hình. Vào File > Project Properties > Script Properties:');
    Logger.log('   BOT_TOKEN = <token từ BotFather>');
    Logger.log('   CHAT_IDS = <chat_id_1>,<chat_id_2>');
    return;
  }

  var text = '✅ <b>Netflix Bot Health Check</b>\n\n'
    + '🤖 Bot đang hoạt động bình thường\n'
    + '📅 ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'HH:mm dd/MM/yyyy') + '\n'
    + '📬 Đang theo dõi Gmail cho email Netflix';

  config.CHAT_IDS.forEach(function(chatId) {
    try {
      UrlFetchApp.fetch('https://api.telegram.org/bot' + config.BOT_TOKEN + '/sendMessage', {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({ chat_id: chatId, text: text, parse_mode: 'HTML' }),
        muteHttpExceptions: true
      });
      Logger.log('✅ Test message sent to: ' + chatId);
    } catch (e) {
      Logger.log('❌ Failed to send to ' + chatId + ': ' + e.message);
    }
  });
}

// ============================================================
// SETUP TRIGGER — Tạo trigger tự động chạy mỗi 1 phút
// ============================================================
function setupTrigger() {
  // Xóa trigger cũ (nếu có)
  ScriptApp.getProjectTriggers().forEach(function(trigger) {
    if (trigger.getHandlerFunction() === 'forwardNetflixToTelegram') {
      ScriptApp.deleteTrigger(trigger);
    }
  });

  // Tạo trigger mới: chạy mỗi 1 phút
  ScriptApp.newTrigger('forwardNetflixToTelegram')
    .timeBased()
    .everyMinutes(1)
    .create();

  Logger.log('✅ Trigger đã được tạo — chạy mỗi 1 phút.');
}

// ============================================================
// DAILY STATUS — Báo cáo trạng thái hàng ngày (tùy chọn)
// Tạo trigger riêng nếu muốn: setupDailyStatus()
// ============================================================
function sendDailyStatus() {
  var config = getConfig_();
  if (!config.BOT_TOKEN || config.CHAT_IDS.length === 0) return;

  // Đếm email Netflix trong 24h qua
  var query = 'from:info@account.netflix.com newer_than:1d';
  var threads = GmailApp.search(query);
  var count = 0;
  threads.forEach(function(t) { count += t.getMessageCount(); });

  var text = '📊 <b>Netflix Bot — Daily Status</b>\n\n'
    + '📅 ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy') + '\n'
    + '📬 Email Netflix 24h qua: ' + count + '\n'
    + '✅ Bot đang hoạt động bình thường';

  config.CHAT_IDS.forEach(function(chatId) {
    try {
      UrlFetchApp.fetch('https://api.telegram.org/bot' + config.BOT_TOKEN + '/sendMessage', {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({ chat_id: chatId, text: text, parse_mode: 'HTML' }),
        muteHttpExceptions: true
      });
    } catch (e) {
      Logger.log('❌ Daily status error: ' + e.message);
    }
  });
}

function setupDailyStatus() {
  // Xóa trigger cũ
  ScriptApp.getProjectTriggers().forEach(function(trigger) {
    if (trigger.getHandlerFunction() === 'sendDailyStatus') {
      ScriptApp.deleteTrigger(trigger);
    }
  });

  // Báo cáo lúc 8:00 sáng mỗi ngày
  ScriptApp.newTrigger('sendDailyStatus')
    .timeBased()
    .everyDays(1)
    .atHour(8)
    .create();

  Logger.log('✅ Daily status trigger đã được tạo — 8:00 AM mỗi ngày.');
}