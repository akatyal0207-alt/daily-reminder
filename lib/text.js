// Turns Hindi and Hinglish into a Latin string the matchers can compare.
// Phrase swaps run before letter-by-letter transliteration so words like
// "बैंक" become "bank", not a rough syllable string.

const PHRASES = [
  ["परसों", " parso "],
  ["आज", " aaj "],
  ["कल", " kal "],
  ["सुबह", " subah "],
  ["दोपहर", " dopahar "],
  ["शाम", " shaam "],
  ["रात", " raat "],
  ["बजे", " baje "],
  ["घंटों", " ghante "],
  ["घंटे", " ghante "],
  ["घंटा", " ghanta "],
  ["मिनट", " minute "],
  ["हर महीने", " har mahine "],
  ["हर महिने", " har mahine "],
  ["हर महिना", " har mahina "],
  ["हर हफ़्ते", " har hafte "],
  ["हर हफ्ते", " har hafte "],
  ["हर दिन", " har din "],
  ["रोज़", " roz "],
  ["रोज", " roz "],
  ["क्या हुआ", " kya hua "],
  ["हो गया है", " ho gaya "],
  ["हो गई है", " ho gayi "],
  ["हो गयी है", " ho gayi "],
  ["हो गया", " ho gaya "],
  ["हो गई", " ho gayi "],
  ["हो गयी", " ho gayi "],
  ["याद दिलाओ", " yaad dilao "],
  ["याद दिलाना", " yaad dilana "],
  ["याद दिला देना", " yaad dila dena "],
  ["पहुँचने", " pahunchne "],
  ["पहुंचने", " pahunchne "],
  ["पहुँचूं", " pahunchun "],
  ["पहुंचूं", " pahunchun "],
  ["पहुँचु", " pahunchu "],
  ["पहुंच", " pahunch "],
  ["पहुँच", " pahunch "],
  ["जब", " jab "],
  ["मैं", " main "],
  ["मुझे", " mujhe "],
  ["बाद", " baad "],
  ["में", " mein "],
  ["वाले", " waale "],
  ["वाला", " waala "],
  ["वाली", " wali "],
  ["काम", " kaam "],
  ["बैंक", " bank "],
  ["दूध", " doodh "],
  ["दवाई", " dawai "],
  ["दवा", " dawa "],
  ["डॉक्टर", " doctor "],
  ["पानी", " paani "],
  ["किराया", " kiraya "],
  ["बाज़ार", " bazaar "],
  ["बाजार", " bazaar "],
  ["फोन", " phone "],
  ["मीटिंग", " meeting "],
  ["सोमवार", " monday "],
  ["मंगलवार", " tuesday "],
  ["बुधवार", " wednesday "],
  ["गुरुवार", " thursday "],
  ["शुक्रवार", " friday "],
  ["शनिवार", " saturday "],
  ["रविवार", " sunday "],
  ["जनवरी", " january "],
  ["फ़रवरी", " february "],
  ["फरवरी", " february "],
  ["मार्च", " march "],
  ["अप्रैल", " april "],
  ["मई", " may "],
  ["जून", " june "],
  ["जुलाई", " july "],
  ["अगस्त", " august "],
  ["सितंबर", " september "],
  ["अक्टूबर", " october "],
  ["नवंबर", " november "],
  ["दिसंबर", " december "],
  ["साढ़े", " sadhe "],
  ["साढे", " sadhe "],
  ["सवा", " sava "],
  ["पौने", " paune "],
  ["आधा", " aadha "],
  ["क्या", " kya "],
  ["हुआ", " hua "],
  ["नहीं", " nahi "],
  ["अभी", " abhi "],
  ["फिर", " phir "],
  ["या", " ya "],
  ["को", " ko "],
  ["का", " ka "],
  ["की", " ki "],
  ["के", " ke "],
];

const CONS = {
  क: "k", ख: "kh", ग: "g", घ: "gh", ङ: "n",
  च: "ch", छ: "chh", ज: "j", झ: "jh", ञ: "n",
  ट: "t", ठ: "th", ड: "d", ढ: "dh", ण: "n",
  त: "t", थ: "th", द: "d", ध: "dh", न: "n",
  प: "p", फ: "f", ब: "b", भ: "bh", म: "m",
  य: "y", र: "r", ल: "l", व: "v", श: "sh", ष: "sh", स: "s", ह: "h",
  क़: "q", फ़: "f", ज़: "z", ड़: "d", ग़: "g",
};

const VOWEL_SIGN = {
  "ा": "aa", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo",
  "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ॉ": "o", "ॅ": "e",
};

const INDEPENDENT = {
  अ: "a", आ: "aa", इ: "i", ई: "ee", उ: "u", ऊ: "oo",
  ए: "e", ऐ: "ai", ओ: "o", औ: "au", ऋ: "ri",
};

const SYNONYM_GROUPS = [
  ["milk", "doodh", "dudh"],
  ["medicine", "dawai", "dawa", "davai"],
  ["doctor", "daktar"],
  ["water", "paani", "pani"],
  ["rent", "kiraya"],
  ["mom", "mummy", "mama", "maa"],
  ["dad", "papa"],
  ["market", "bazaar", "bajar"],
  ["phone", "call", "fon"],
  ["pills", "goli"],
  ["groceries", "kirana", "kiraana"],
  ["trash", "kachra"],
  ["home", "ghar"],
  ["meeting"],
  ["bank"],
];

const SYNONYM = new Map();
for (const group of SYNONYM_GROUPS) {
  for (const word of group) SYNONYM.set(word, group[0]);
}

function escapeReg(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function applyPhrases(input) {
  let s = input;
  const ordered = [...PHRASES].sort((a, b) => b[0].length - a[0].length);
  for (const [from, to] of ordered) {
    const re = new RegExp(`(^|\\s)${escapeReg(from)}(?=\\s|$)`, "g");
    s = s.replace(re, `$1${to.trim()} `);
  }
  return s;
}

function transliterateWord(word) {
  let out = "";
  for (let i = 0; i < word.length; i += 1) {
    const ch = word[i];
    if (ch === "्") continue;
    if (ch === "़" || ch === "्") continue;
    if (VOWEL_SIGN[ch]) {
      out += VOWEL_SIGN[ch];
      continue;
    }
    if (INDEPENDENT[ch]) {
      out += INDEPENDENT[ch];
      continue;
    }
    if (ch === "ं" || ch === "ँ") {
      out += "n";
      continue;
    }
    if (CONS[ch]) {
      const next = word[i + 1];
      out += CONS[ch];
      if (next === "्") continue;
      if (next && (VOWEL_SIGN[next] || INDEPENDENT[next] === undefined && false)) continue;
      if (next && VOWEL_SIGN[next]) continue;
      if (next && (next === "ं" || next === "ँ")) {
        out += "a";
        continue;
      }
      out += "a";
      continue;
    }
  }
  return out.replace(/a$/, "");
}

export function latinize(input) {
  let s = String(input ?? "").normalize("NFKC");
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, "");
  s = s.replace(/[०-९]/g, (ch) => String("०१२३४५६७८९".indexOf(ch)));
  s = applyPhrases(s);
  s = s.replace(/[\u0900-\u097F]+/g, (chunk) => ` ${transliterateWord(chunk)} `);
  s = s.toLowerCase();
  s = s.replace(/[’']/g, "");
  s = s.replace(/[^a-z0-9:.\s+-]/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

export function canonicalizeToken(token) {
  return SYNONYM.get(token) || token;
}

export function tokensOf(input) {
  return latinize(input)
    .split(/\s+/)
    .filter(Boolean)
    .map(canonicalizeToken);
}
