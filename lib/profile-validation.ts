import { canFollowBaselineItem } from "./baseline-effects";
import { blockKey, conditionLineIssue, MAX_CONDITIONS, MAX_CONDITION_LENGTH, MAX_OVERLAYS } from "./base-overlays";
import { getCatalog, STYLE_LABELS, type CatalogBundle } from "./data";
import { dropConditionsIssue } from "./drop-conditions";
import { PROFILE_VALIDATION_ERRORS as E } from "./i18n/domain";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./i18n/locale";
import { mapIconShapes } from "./effect-labels";
import { normalizeProfile } from "./profile";
import { resolveRuleItemIds } from "./rule-target";
import type { BaseOverlay, BuiltinSound, FilterProfile, FilterRule, PresetSound, PricePoint, RuleEffects, UnifiedSoundSettings } from "./types";

export const MAX_UNIFIED_SOUNDS = 200;

const safeName=(value:string)=>value.replace(/[^a-zA-Z0-9._-]/g,'_');
const beamPattern=/^(Red|Orange|Yellow|Green|Blue|Cyan|Purple|Pink|White|Brown|Grey)( Temp)?$/;
const iconPattern=new RegExp(`^[012] (Red|Orange|Yellow|Green|Blue|Cyan|Purple|Pink|White|Brown|Grey) (${mapIconShapes.join("|")})$`);
const colorPattern=/^\d{1,3} \d{1,3} \d{1,3}( \d{1,3})?$/;
const number=(value:unknown,min:number,max:number)=>typeof value==='number'&&Number.isFinite(value)&&value>=min&&value<=max;
const validBuiltinSound=(sound:BuiltinSound)=>sound.type==='builtin'&&Number.isInteger(sound.id)&&number(sound.id,1,16)&&number(sound.volume,0,300)&&(sound.positional===undefined||typeof sound.positional==='boolean');


function validatePoint(point:PricePoint,label:string,l:UiLocale){
 if(!point||typeof point!=='object')throw new Error(E.invalidField(label,l));
 if(!number(point.amount,0,1e12)||!['divine','chaos','exalted','annulment'].includes(point.currency))throw new Error(E.invalidField(label,l));
}

function validateRule(rule:FilterRule,ids:Set<string>,catalog:CatalogBundle,l:UiLocale){
 if(!rule||typeof rule.id!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(rule.id)||ids.has(rule.id))throw new Error(E.invalidRule(l));
 ids.add(rule.id);
 if(typeof rule.name!=='string'||!rule.name.trim()||rule.name.length>100||/[\r\n]/.test(rule.name))throw new Error(E.ruleNameLength(l));
 if(typeof rule.enabled!=='boolean'||typeof rule.hidden!=='boolean')throw new Error(E.invalidRule(l));
 if(rule.continue!==undefined&&typeof rule.continue!=='boolean')throw new Error(E.invalidRule(l));
 if(rule.followBaseline!==undefined&&rule.followBaseline!==false)throw new Error(E.invalidFollowBaseline(l));
 const source=rule.baselineEffectItemId;
 if(source!==undefined&&(typeof source!=='string'||!canFollowBaselineItem(catalog.filterItemsById.get(source))))throw new Error(E.invalidBaselineEffectItem(l));
 if(rule.effectPresetId!==undefined&&(typeof rule.effectPresetId!=='string'||rule.effectPresetId.length>60||!/^[a-zA-Z0-9_-]+$/.test(rule.effectPresetId)))throw new Error(E.invalidEffectPreset(l));
 if(!rule.target||typeof rule.target!=='object')throw new Error(E.missingTargetItems(l));
 const itemIds=rule.target.itemIds;
 if(!Array.isArray(itemIds)||itemIds.length>2000||itemIds.some(id=>typeof id!=='string'||!catalog.filterItemsById.has(id)))throw new Error(E.invalidRuleItems(l));
 const categoryPaths=rule.target.categoryPaths;
 if(categoryPaths!==undefined){
  if(!Array.isArray(categoryPaths)||categoryPaths.length>100||categoryPaths.some(path=>!Array.isArray(path)||!path.length||path.some(part=>typeof part!=='string'||!part)||!catalog.validCategoryPaths.has(path.join('/'))))throw new Error(E.invalidRuleItems(l));
 }
 const excludedItemIds=rule.target.excludedItemIds;
 if(excludedItemIds!==undefined){
  if(!Array.isArray(excludedItemIds)||excludedItemIds.length>2000||excludedItemIds.some(id=>typeof id!=='string'||!catalog.filterItemsById.has(id)))throw new Error(E.invalidRuleItems(l));
 }
 if(resolveRuleItemIds(rule.target,catalog).length>4000)throw new Error(E.invalidRuleItems(l));
 const range=rule.target.range;
 if(range){
  if(typeof range!=='object')throw new Error(E.invalidPriceRange(l));
  if(range.min)validatePoint(range.min,E.priceMin(l),l);
  if(range.max)validatePoint(range.max,E.priceMax(l),l);
 }
 if(rule.target.itemEnabled!==undefined&&typeof rule.target.itemEnabled!=='boolean')throw new Error(E.invalidRule(l));
 if(rule.target.priceEnabled!==undefined&&typeof rule.target.priceEnabled!=='boolean')throw new Error(E.invalidRule(l));
 const dropIssue = dropConditionsIssue(rule, catalog.version, l);
 if (dropIssue) throw new Error(E.ruleDropIssue(rule.name,dropIssue,l));
 validateEffects(rule.effects??{},false,l);
}

function validateSound(sound:PresetSound|undefined,l:UiLocale){
 if(!sound)return;
 if(sound.type==='baseline'){
  const name=sound.fileName;
  if(typeof name!=='string'||name.length>1024||name.split(';').some(file=>!/^.+\.(mp3|wav|ogg)$/i.test(file)||file.split('/').some(part=>!part||part==='.'||part==='..'||/[\\:"<>|?*\x00-\x1f]/.test(part))))throw new Error(E.invalidBaselineSoundPath(l));
  if(sound.fallback!==undefined&&(!sound.optional||!sound.fallback||!validBuiltinSound(sound.fallback)))throw new Error(E.invalidFallbackSound(l));
  if(sound.optional!==undefined&&typeof sound.optional!=='boolean'||sound.volume!==undefined&&!number(sound.volume,0,300))throw new Error(E.invalidSound(l));
 }else if(sound.type==='builtin'){
  if(!validBuiltinSound(sound))throw new Error(E.invalidSound(l));
 }else if(sound.type==='custom'){
  if(typeof sound.fileName!=='string'||safeName(sound.fileName)!==sound.fileName||!/^.+\.(mp3|wav|ogg)$/i.test(sound.fileName)||(sound.volume!==undefined&&!number(sound.volume,0,300)))throw new Error(E.invalidSound(l));
 }else if(sound.type==='neversink'){
  if(typeof sound.fileName!=='string'||safeName(sound.fileName)!==sound.fileName||!/^.+\.(mp3|wav|ogg)$/i.test(sound.fileName)||(sound as {volume?:unknown}).volume!==undefined)throw new Error(E.invalidSound(l));
 }else{
  throw new Error(E.invalidSound(l));
 }
}

/** 特效和音效的取值范围。修改可以把光柱设成 `None`，把基础规则原本的光柱去掉。 */
function validateEffects(effects:RuleEffects|undefined,allowNoBeam:boolean,l:UiLocale){
 if(!effects)return;
 if(effects.beam!==undefined&&!(allowNoBeam&&effects.beam==='None')&&!beamPattern.test(effects.beam))throw new Error(E.invalidBeam(l));
 if(effects.icon!==undefined&&!iconPattern.test(effects.icon))throw new Error(E.invalidMapIcon(l));
 const font=effects.font;
 if(font){
  if(font.fontSize!==undefined&&(!Number.isInteger(font.fontSize)||!number(font.fontSize,1,45)))throw new Error(E.fontSizeRange(l));
  for(const color of [font.textColor,font.borderColor,font.backgroundColor])if(color!==undefined&&(!colorPattern.test(color)||color.split(' ').some(n=>+n>255)))throw new Error(E.invalidColor(l));
 }
 validateSound(effects.sound,l);
}

function validateUnifiedSounds(unified:UnifiedSoundSettings|undefined,ids:Set<string>,catalog:CatalogBundle,l:UiLocale){
 if(unified===undefined)return;
 if(!unified||typeof unified!=='object'||Array.isArray(unified)||typeof unified.enabled!=='boolean'||!Array.isArray(unified.entries))throw new Error(E.invalidUnifiedSounds(l));
 if(unified.entries.length>MAX_UNIFIED_SOUNDS)throw new Error(E.tooManyUnifiedSounds(l));
 for(const entry of unified.entries){
  if(!entry||typeof entry!=='object'||Array.isArray(entry)||typeof entry.id!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(entry.id)||ids.has(entry.id)||typeof entry.enabled!=='boolean')throw new Error(E.invalidUnifiedSoundEntry(l));
  ids.add(entry.id);
  const itemIds=entry.itemIds;
  if(!Array.isArray(itemIds)||itemIds.length>2000||itemIds.some(id=>typeof id!=='string'||!catalog.filterItemsById.has(id)))throw new Error(E.invalidUnifiedSoundItems(l));
  if(entry.muted!==undefined&&typeof entry.muted!=='boolean')throw new Error(E.invalidUnifiedSoundEntry(l));
  if(entry.muted===true){
   if(entry.sound!==undefined)throw new Error(E.invalidUnifiedSoundEntry(l));
  }else{
   if(!entry.sound||typeof entry.sound!=='object')throw new Error(E.invalidUnifiedSoundEntry(l));
   validateSound(entry.sound,l);
  }
 }
}

/** 一处对基础规则的修改。`ids` 和规则共用；`keys` 保证同一条基础规则只有一处修改。 */
function validateOverlay(overlay:BaseOverlay,ids:Set<string>,keys:Set<string>,l:UiLocale){
 if(!overlay||typeof overlay.id!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(overlay.id)||ids.has(overlay.id))throw new Error(E.invalidOverlay(l));
 ids.add(overlay.id);
 if(typeof overlay.baseName!=='string'||!overlay.baseName.length||overlay.baseName.length>260||/[\x00-\x1f]/.test(overlay.baseName))throw new Error(E.invalidOverlaySource(l));
 if(!Array.isArray(overlay.conditions)||!overlay.conditions.length||overlay.conditions.length>MAX_CONDITIONS||overlay.conditions.some(line=>typeof line!=='string'||!line.trim()||line.length>MAX_CONDITION_LENGTH||/[\r\n]/.test(line)))throw new Error(E.invalidOverlayConditions(l));
 const key=blockKey(overlay.conditions);
 if(keys.has(key))throw new Error(E.duplicateOverlay(l));
 keys.add(key);
 if(overlay.hidden!==undefined&&typeof overlay.hidden!=='boolean')throw new Error(E.invalidOverlay(l));
 if(typeof overlay.enabled!=='boolean')throw new Error(E.invalidOverlay(l));
 if(overlay.conditionLines!==undefined){
  if(!Array.isArray(overlay.conditionLines)||overlay.conditionLines.length>MAX_CONDITIONS)throw new Error(E.invalidOverlayConditionLines(l));
  for(const line of overlay.conditionLines){
   if(typeof line!=='string')throw new Error(E.invalidOverlayConditionLines(l));
   const issue=conditionLineIssue(line,l);
   if(issue)throw new Error(E.invalidOverlayConditionLinesDetail(issue,l));
  }
 }
 if(!overlay.effects||typeof overlay.effects!=='object')throw new Error(E.invalidOverlay(l));
 validateEffects(overlay.effects,true,l);
}

export function validateProfile(input:unknown,l:UiLocale=DEFAULT_UI_LOCALE):FilterProfile {
 const p=normalizeProfile(input,l);
 if(!Number.isInteger(p.strictness)||p.strictness<0||p.strictness>6||!Object.prototype.hasOwnProperty.call(STYLE_LABELS,p.style)||!['cn','tw','us'].includes(p.locale))throw new Error(E.invalidProfileSettings(l));
 const base=p.baseFilter;
 const name=(value:unknown)=>typeof value==='string'&&value.length>0&&value.length<=260&&!/[\x00-\x1f]/.test(value);
 const path=(value:unknown)=>typeof value==='string'&&value.length>0&&value.length<=32767&&!/[\x00-\x1f]/.test(value);
 if (base !== undefined) {
  const validLocation = base?.kind === 'local' && path(base.path)
   || base?.kind === 'subscribed' && ['online', 'wegame'].includes(base.source) && path(base.directory) && path(base.entry)
   || base?.kind === 'downloaded' && name(base.source) && name(base.version) && path(base.entry)
   || base?.kind === 'imported' && /^[0-9a-f]{32}$/.test(base.id) && path(base.entry);
  if (!validLocation || !name(base.name)) throw new Error(E.invalidBaseFilterSource(l));
 }
 if(p.baseFilterHint!==undefined&&!name(p.baseFilterHint))throw new Error(E.invalidBaseFilterName(l));
 if (p.server !== 'tencent' && (!p.league || !p.originalLeague))throw new Error(E.invalidLeague(l));
 if(!Array.isArray(p.rules)||p.rules.length>100)throw new Error(E.tooManyRules(l));
 const catalog = getCatalog(p.gameVersion ?? p.league);
 const ids=new Set<string>();
 for(const rule of p.rules)validateRule(rule,ids,catalog,l);
 if(!Array.isArray(p.overlays)||p.overlays.length>MAX_OVERLAYS)throw new Error(E.tooManyOverlays(l));
 if(typeof p.editsEnabled!=='boolean')throw new Error(E.invalidEditsEnabled(l));
 const keys=new Set<string>();
 for(const overlay of p.overlays)validateOverlay(overlay,ids,keys,l);
 validateUnifiedSounds(p.unifiedSounds,ids,catalog,l);
 if(!Array.isArray(p.skippedItemIds)||p.skippedItemIds.length>5000||p.skippedItemIds.some(id=>typeof id!=='string'||!catalog.filterItemsById.has(id)))throw new Error(E.invalidSkippedItems(l));
 return JSON.parse(JSON.stringify(p));
}
