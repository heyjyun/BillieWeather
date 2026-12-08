// Financial NLP engine: description normalization, merchant resolution and layered classification
// over the lexicon in schema/nlp. Architecture: docs/architecture/nlp-v2/.
export { detectLanguage, type Detected, type Language, type LegacyLang, type Script } from "./language";
export { fold, tokenize, PhraseSet, compact, ocrSkeleton, editDistance, hasCjk } from "./fold";
export { LEXICON_VERSION, APPLY_THRESHOLD, SUGGEST_THRESHOLD, validateLexicon, lexiconStats, type Entity, type SemanticRule } from "./lexicon";
export { normalizeDescription, cleanDescription, MAX_DESCRIPTION, type Normalized } from "./normalize";
export { resolveMerchant, unknownMerchantName, type MerchantMatch, type MerchantMethod } from "./merchant";
export { FinancialNlp, sharedNlp, type Classification, type ClassifyInput, type Override, type Evidence, type Method, type Band, type Reason } from "./classify";
export { parityOutput, type ParityOutput } from "./parity";
