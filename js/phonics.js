'use strict';
// ================================================================ phonics
// THE WORD BANK (v1.32.0): the start of a reusable reading-content layer.
// Literacy modes ask the bank for words by their PHONICS, not by list, so
// hundreds of words can be organized later without rewriting any mode:
//   phonicsWords(w => w.pattern === 'CVC' && w.vowel === 'a')
//
// A record:
//   word        'cat'            lower case, the spelling
//   image       'cat'            LB_ICONS key (defaults to the word)
//   speech      'cat'            what Speech.say() reads (defaults to the word;
//                                override when TTS mispronounces a spelling)
//   pattern     'CVC'            letters as consonant/vowel (derived)
//   vowel       'a'              the short vowel (CVC words; derived)
//   onset/coda  'c' / 't'        beginning + ending sounds, as letters (derived)
//   family      '-at'            the rime = word family (derived)
//   difficulty  1                1 = first-year readers
//   Later, without breaking anything: phonemes, clip ids, rhymes, blends...
//
// Rules for this first set (Short Vowels): whole-word CVC only — no silent e,
// vowel teams, digraphs or irregular spellings; every picture must be named
// instantly by a 5-year-old (hen -> "chicken" and net/fin -> ambiguous were
// cut for that reason; six and ten are drawn as big numerals).

const PH_VOWELS = 'aeiou';

function phonicsRecord(word, extra) {
  const pattern = word.split('').map(c => PH_VOWELS.includes(c) ? 'V' : 'C').join('');
  const vi = pattern.indexOf('V');
  const r = {
    word,
    image: word,
    speech: word,
    pattern,
    vowel: vi >= 0 ? word[vi] : '',
    onset: word.slice(0, Math.max(vi, 0)),
    coda: word.slice(pattern.lastIndexOf('V') + 1),
    family: vi >= 0 ? '-' + word.slice(vi) : '',
    difficulty: 1
  };
  return Object.assign(r, extra || {});
}

const WORD_BANK = {};
function phonicsAdd(words, extra) {
  for (const w of words) WORD_BANK[w] = phonicsRecord(w, extra);
}
function phonicsWords(pred) {
  return Object.keys(WORD_BANK).map(k => WORD_BANK[k]).filter(pred || (() => true));
}

// ---- short-vowel CVC words: four per vowel, pictures reused wherever the
// kid-verified LB_ICONS set already had one (wig/bib/six/web/pen/ten are new)
phonicsAdd(['cat', 'bat', 'hat', 'fan']);
phonicsAdd(['bed', 'web', 'pen', 'ten']);
phonicsAdd(['pig', 'wig', 'bib', 'six']);
phonicsAdd(['dog', 'log', 'box', 'fox']);
phonicsAdd(['bug', 'sun', 'cup', 'bus']);
