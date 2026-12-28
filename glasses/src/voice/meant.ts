// Was anything said at all? Services that write down speech invent words when there is only noise: a "yes", a "thank you", the last
// line of a film's subtitles. Nobody asks that, so it is not sent.

/** Whole texts that come out of silence. */
const INVENTED = /^(субтитры .*|редактор субтитров.*|корректор .*|продолжение следует|спасибо за (просмотр|внимание)|подписывайтесь.*|.*dima ?torzok.*|thank(s| you)( so much)? for (watching|listening).*|(please )?(like and )?subscribe.*|subtitles? by.*|.*amara ?org.*|untertitel.*|sous titres.*|subtítulos.*|sottotitoli.*|legendas.*|napisy.*|altyazı.*|字幕.*|请不吝点赞.*|谢谢(观看|大家)|ご視聴ありがとうございました|시청해 ?주셔서 감사합니다)$/iu;
/** Words that ask nothing when they stand alone. */
const ALONE = new Set('да нет ага угу неа ну мм ммм м э ээ эм а и о у так вот ой ах хм спасибо пока привет-привет yes yeah yep no nope ok okay uh um hmm hm mm mmm ah oh so you bye the and a i thanks thank ja nein hm äh ähm danke tschüss oui non euh merci sí si no eh gracias sì grazie sim não obrigado obrigada tak nie dziękuję evet hayır teşekkürler так ні ага дякую はい いいえ うん ええ えっと ありがとう ございます 嗯 啊 对 好 是 谢谢 네 예 아니요 음 어 감사합니다'.split(' '));

const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** Words out of nothing, whoever is listened to. */
export const invented = (text: string): boolean => INVENTED.test(words(text).join(' '));
/** `expects`: the last answer asked something, so a "yes" is one. `voiced`: how long a voice was there, in ms. */
export function meant(text: string, voiced: number, expects = false): boolean {
  const l = words(text);
  if (!l.length) return /[?？]/.test(text);
  if (invented(text)) return false;
  if (l.length > 4 || !l.every((w) => ALONE.has(w))) return true;
  return expects && voiced >= 150;
}
