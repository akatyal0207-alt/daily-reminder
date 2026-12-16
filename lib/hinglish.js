// Devanagari -> natural romanized Hinglish (Latin letters), for showing and saving.
// Not academic IAST: "kal subah 5 baje doodh lena". Handles schwa deletion and
// nasal marks, keeps digits, and leaves Latin words and punctuation alone.

const DEVANAGARI = /[\u0900-\u097F]/;

const WORDS = {
  "कल": "kal", "आज": "aaj", "परसों": "parson", "परसो": "parson",
  "सुबह": "subah", "दोपहर": "dopahar", "शाम": "shaam", "रात": "raat", "बजे": "baje",
  "दूध": "doodh", "लेना": "lena", "लेनी": "leni", "लेने": "lene", "लो": "lo",
  "करना": "karna", "करनी": "karni", "करने": "karne", "करो": "karo", "करें": "karen",
  "जाना": "jaana", "जानी": "jaani", "आना": "aana", "देना": "dena", "देनी": "deni",
  "भरना": "bharna", "लाना": "laana", "भेजना": "bhejna", "पढ़ना": "padhna", "पढ़नी": "padhni",
  "खाना": "khana", "पीना": "peena", "सोना": "sona", "उठना": "uthna", "मिलना": "milna",
  "देखना": "dekhna", "बोलना": "bolna", "पूछना": "poochhna", "रखना": "rakhna", "धोना": "dhona",
  "खरीदना": "khareedna", "ख़रीदना": "khareedna", "भूलना": "bhoolna", "निकालना": "nikaalna",
  "है": "hai", "हैं": "hain", "था": "tha", "थी": "thi", "थे": "the", "होगा": "hoga", "होगी": "hogi",
  "हो": "ho", "गया": "gaya", "गई": "gayi", "गयी": "gayi", "गए": "gaye", "हुआ": "hua", "हुई": "hui",
  "को": "ko", "का": "ka", "की": "ki", "के": "ke", "से": "se", "में": "mein", "पर": "par", "पे": "pe",
  "और": "aur", "या": "ya", "भी": "bhi", "तो": "to", "ही": "hi", "नहीं": "nahi", "ना": "na", "मत": "mat",
  "मैं": "main", "मुझे": "mujhe", "मुझको": "mujhko", "मेरा": "mera", "मेरी": "meri", "मेरे": "mere",
  "हम": "hum", "हमें": "humein", "हमारा": "hamara", "आप": "aap", "तुम": "tum", "यह": "yeh", "ये": "ye",
  "वह": "woh", "वो": "wo", "इस": "is", "उस": "us", "क्या": "kya", "कब": "kab", "कहाँ": "kahan",
  "कहां": "kahan", "कौन": "kaun", "कैसे": "kaise", "क्यों": "kyon", "क्यूं": "kyun",
  "बाद": "baad", "पहले": "pehle", "फिर": "phir", "अभी": "abhi", "जब": "jab", "तब": "tab",
  "हर": "har", "दिन": "din", "रोज़": "roz", "रोज": "roz", "हफ्ते": "hafte", "हफ़्ते": "hafte",
  "महीने": "mahine", "महीना": "mahina", "घंटे": "ghante", "घंटा": "ghanta", "मिनट": "minute",
  "साल": "saal", "समय": "samay", "वाला": "wala", "वाले": "wale", "वाली": "wali",
  "याद": "yaad", "दिलाना": "dilana", "दिलाओ": "dilao", "काम": "kaam", "पहुँचने": "pahunchne",
  "पहुंचने": "pahunchne", "पहुंचना": "pahunchna", "पहुँचना": "pahunchna",
  "सोमवार": "somvar", "मंगलवार": "mangalvar", "बुधवार": "budhvar", "गुरुवार": "guruvar",
  "बृहस्पतिवार": "brihaspativar", "शुक्रवार": "shukravar", "शनिवार": "shanivar", "रविवार": "ravivar", "इतवार": "itwar",
  "एक": "ek", "दो": "do", "तीन": "teen", "चार": "char", "पांच": "paanch", "पाँच": "paanch",
  "छह": "chhe", "छे": "chhe", "छः": "chhe", "सात": "saat", "आठ": "aath", "नौ": "nau", "दस": "das",
  "साढ़े": "sadhe", "साढे": "sadhe", "सवा": "sava", "पौने": "paune", "आधा": "aadha",
  "पानी": "paani", "दवाई": "dawai", "दवा": "dawa", "दवाईयाँ": "dawaiyan", "बिल": "bill",
  "किराया": "kiraya", "घर": "ghar", "बाज़ार": "bazaar", "बाजार": "bazaar", "सब्ज़ी": "sabzi", "सब्जी": "sabzi",
  "बच्चा": "bachcha", "बच्चे": "bachche", "बच्चों": "bachchon", "बच्चो": "bachcho",
  "माँ": "maa", "मां": "maa", "मम्मी": "mummy", "पापा": "papa", "पिता": "pita", "भाई": "bhai",
  "बहन": "behen", "पत्नी": "patni", "बेटा": "beta", "बेटी": "beti", "दोस्त": "dost",
  "नमस्ते": "namaste", "ज़िंदगी": "zindagi", "जिंदगी": "zindagi", "पंजाबी": "punjabi", "हिन्दी": "hindi", "किताब": "kitaab", "पैसा": "paisa", "पैसे": "paise", "खाना.": "khana",
  "सुबह.": "subah", "जल्दी": "jaldi", "देर": "der", "सामान": "saamaan", "गाड़ी": "gaadi", "गाडी": "gaadi",
  "कपड़े": "kapde", "कपड़े": "kapde", "कचरा": "kachra", "चाय": "chai", "रोटी": "roti", "फल": "phal",
  "अस्पताल": "hospital", "दुकान": "dukaan", "मंदिर": "mandir", "पूजा": "pooja", "त्योहार": "tyohaar",
  "जन्मदिन": "janamdin", "शादी": "shaadi", "छुट्टी": "chhutti", "परीक्षा": "pariksha", "क्लास": "class",
  // English loanwords that speech recognition writes in Devanagari
  "स्कूल": "school", "ऑफिस": "office", "ऑफ़िस": "office", "आफिस": "office", "फ़ोन": "phone", "फोन": "phone",
  "डॉक्टर": "doctor", "डाक्टर": "doctor", "मीटिंग": "meeting", "बैंक": "bank", "कॉल": "call",
  "मैसेज": "message", "ईमेल": "email", "मेल": "mail", "क्लास_": "class", "ट्रेन": "train", "बस": "bus",
  "फ्लाइट": "flight", "टिकट": "ticket", "पासपोर्ट": "passport", "वीज़ा": "visa", "वीजा": "visa",
  "शनाया": "Shanaya", "नमित": "Namit", "नेहा": "Neha", "आदित्य": "Aditya",
  "जिम": "gym", "पार्क": "park", "मॉल": "mall", "स्टोर": "store", "शॉपिंग": "shopping",
  "ऑनलाइन": "online", "पेमेंट": "payment", "कार्ड": "card", "अकाउंट": "account", "टैक्स": "tax",
  "इंश्योरेंस": "insurance", "अपॉइंटमेंट": "appointment", "अपॉइंट्मेंट": "appointment", "इंटरव्यू": "interview",
  "प्रोजेक्ट": "project", "रिपोर्ट": "report", "फॉर्म": "form", "फार्म": "form", "कंप्यूटर": "computer",
  "लैपटॉप": "laptop", "चार्जर": "charger", "बैटरी": "battery", "पेट्रोल": "petrol", "गैस": "gas",
  "बिजली": "bijli", "पार्सल": "parcel", "डिलीवरी": "delivery", "ऑर्डर": "order", "आर्डर": "order",
  "हॉस्पिटल": "hospital", "क्लिनिक": "clinic", "मेडिसिन": "medicine", "टैबलेट": "tablet",
  "टीवी": "TV", "फ्रिज": "fridge", "वाशिंग": "washing", "मशीन": "machine", "किचन": "kitchen",
  "लांच": "lunch", "डिनर": "dinner", "ब्रेकफास्ट": "breakfast", "कॉफी": "coffee", "केक": "cake",
  "पार्टी": "party", "गिफ्ट": "gift", "फोटो": "photo", "वीडियो": "video", "गेम": "game",
  "चेक": "check", "कैंसल": "cancel", "बुक": "book", "बुकिंग": "booking", "रिन्यू": "renew",
  "पिक": "pick", "ड्रॉप": "drop", "अप": "up", "प्लीज": "please", "ओके": "ok",
};

const CONS = {
  "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n",
  "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "n",
  "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
  "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
  "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m",
  "य": "y", "र": "r", "ल": "l", "ळ": "l", "व": "v",
  "श": "sh", "ष": "sh", "स": "s", "ह": "h",
  "क़": "q", "ख़": "kh", "ख़": "kh", "ग़": "g", "ज़": "z", "ड़": "d", "ढ़": "dh", "फ़": "f", "य़": "y",
};
const SIGNS = {
  "ा": "aa", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo", "ृ": "ri",
  "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ॉ": "o", "ॅ": "e", "ॆ": "e", "ॊ": "o",
};
const INDEP = {
  "अ": "a", "आ": "aa", "इ": "i", "ई": "ee", "उ": "u", "ऊ": "oo", "ऋ": "ri",
  "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au", "ऑ": "o", "ऍ": "e",
};
const NASAL = new Set(["\u0902", "\u0901"]);
const VIRAMA = "्";
const NUKTA = "़";

function unitsOf(word) {
  // Split a Devanagari word into consonant/vowel units.
  const chars = [...word.normalize("NFC")];
  const units = [];
  for (let i = 0; i < chars.length; i += 1) {
    let ch = chars[i];
    if (chars[i + 1] === NUKTA && CONS[ch + NUKTA]) { ch = ch + NUKTA; i += 1; }
    else if (chars[i + 1] === NUKTA) { i += 1; }
    if (CONS[ch]) {
      const u = { c: CONS[ch], v: "a", inherent: true, end: false, nasal: "" };
      const next = chars[i + 1];
      if (next === VIRAMA) { u.v = ""; u.inherent = false; u.end = true; i += 1; }
      else if (next && SIGNS[next] !== undefined) { u.v = SIGNS[next]; u.inherent = false; i += 1; }
      units.push(u);
      continue;
    }
    if (INDEP[ch]) { units.push({ c: "", v: INDEP[ch], inherent: false, indep: true, nasal: "" }); continue; }
    if (NASAL.has(ch)) { if (units.length) units[units.length - 1].nasal = "n"; continue; }
    if (ch === "ः") { if (units.length) units[units.length - 1].v += "h"; continue; }
    if (/[0-9०-९]/.test(ch)) { units.push({ raw: /[०-९]/.test(ch) ? String("०१२३४५६७८९".indexOf(ch)) : ch }); continue; }
    if (DEVANAGARI.test(ch)) continue; // other marks (avagraha, vedic) dropped
    units.push({ raw: ch });
  }
  return units;
}

function romanWord(word) {
  if (WORDS[word]) return WORDS[word];
  const plain = word.normalize("NFC");
  if (WORDS[plain]) return WORDS[plain];
  const u = unitsOf(word);
  const n = u.length;
  // Final inherent schwa is silent (except a one-letter word).
  if (n > 1 && u[n - 1].inherent && u[n - 1].c && !u[n - 1].nasal) u[n - 1].v = "";
  // Middle schwa deletion, right to left: schwa drops when the unit before has a vowel
  // and the unit after has a vowel.
  for (let i = n - 2; i >= 1; i -= 1) {
    const cur = u[i];
    if (!cur.inherent || cur.v !== "a" || cur.nasal) continue;
    const prev = u[i - 1];
    const next = u[i + 1];
    if (!prev || prev.raw !== undefined || !prev.v) continue;
    if (!next || next.raw !== undefined || !next.v) continue;
    cur.v = "";
  }
  let out = "";
  for (let i = 0; i < n; i += 1) {
    const cur = u[i];
    if (cur.raw !== undefined) { out += cur.raw; continue; }
    let c = cur.c;
    if (c === "v" && i > 0 && u[i - 1].c && !u[i - 1].v) c = "w";
    if (cur.indep && i > 0 && u[i - 1].v && !u[i - 1].nasal) out += "";
    out += c + cur.v;
    if (cur.nasal) {
      const next = u[i + 1];
      const nc = next && next.c ? next.c : "";
      out += nc && /^(p|b|m)/.test(nc) ? "m" : "n";
    }
  }
  // Natural Hinglish endings: final aa -> a, final ee -> i (apna, ladka, hindi).
  if (n > 1) {
    if (/[^aeiou]aa$/.test(out)) out = out.slice(0, -1);
    else if (/[^aeiou]ee$/.test(out)) out = out.slice(0, -2) + "i";
  }
  return out;
}

export function hasDevanagari(text) {
  return DEVANAGARI.test(String(text ?? ""));
}

export function romanizeHinglish(input) {
  const s = String(input ?? "").normalize("NFC").replace(/[\u200B-\u200D\uFEFF]/g, "");
  if (!DEVANAGARI.test(s)) return s;
  const out = s.replace(/[\u0900-\u097F\u0958-\u095F]+/g, (run) => romanWord(run));
  // Anything left in the block (shouldn't happen) is removed, never shown.
  return out.replace(/[\u0900-\u097F]/g, "").replace(/[ \t]+/g, " ").trim();
}

// Last-resort: remove Devanagari entirely.
export function stripDevanagari(input) {
  return String(input ?? "").replace(/[\u0900-\u097F]/g, "").replace(/\s+/g, " ").trim();
}
