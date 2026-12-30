# 方案、规则与基础规则修改 JSON 模板

## 1. 价格档隐藏规则（按全目录可计价物品）

`itemEnabled: false` 且 `priceEnabled: true` 覆盖全部可计价物品；区间左闭右开 `[min, max)`，隐藏规则必须设 `max` 上限：

```json
{
  "name": "隐藏低于 10E 物品",
  "enabled": true,
  "hidden": true,
  "target": {
    "itemEnabled": false,
    "itemIds": [],
    "priceEnabled": true,
    "range": {
      "max": { "amount": 10, "currency": "exalted" }
    }
  },
  "effects": {}
}
```

## 2. 按分类 + 掉落条件高亮（配合 `categoryPaths` 自动展开）

`poe2rf scheme rule add` 会自动展开 `categoryPaths` / `excludeCategoryPaths` 并过滤不兼容当前 `dropConditions` 的基底（如未鉴定阶级自动排除珠宝与圣物）：

```json
{
  "name": "装备 物等≥81 且 阶≥5",
  "enabled": true,
  "hidden": false,
  "baselineEffectItemId": "exalted-orb",
  "target": {
    "itemEnabled": true,
    "itemIds": [],
    "categoryPaths": ["equipment"],
    "priceEnabled": false,
    "dropConditions": {
      "itemLevel": { "enabled": true, "bounds": [{ "op": ">=", "value": 81 }] },
      "unidentifiedTier": { "enabled": true, "bounds": [{ "op": ">=", "value": 5 }] }
    }
  },
  "effects": {}
}
```

可用 `dropConditions` 字段：
- `itemLevel`：`{ "enabled": true, "bounds": [{ "op": ">=", "value": 81 }] }`，`op` 取 `>=`、`>`、`=`、`<`、`<=`
- `unidentifiedTier`：未鉴定非传奇装备（不含珠宝/圣物），同 `bounds` 结构；启用时隐式限定为未鉴定魔法/稀有装备
- `identified`：`{ "enabled": true, "value": false | true }`（`false` 未鉴定、`true` 已鉴定，适用于装备、传奇、换界石、碑牌等；与 `unidentifiedTier` 互斥当 `value: true`）
- `sockets`：带孔装备，同 `bounds` 结构
- `stackSize`：可堆叠物品（金币、通货等），同 `bounds` 结构
- `rarity`：单选 `{ "enabled": true, "value": "Normal" | "Magic" | "Rare" | "Unique" }` 或多选 `{ "enabled": true, "values": ["Magic", "Rare"] }`

## 3. 固定特效 `effects` 格式

使用固定特效时**不要**设置 `baselineEffectItemId`：

```json
{
  "beam": "Red",
  "icon": "0 Red Star",
  "font": {
    "fontSize": 45,
    "textColor": "255 0 0 255",
    "borderColor": "255 0 0 255",
    "backgroundColor": "255 255 255 255"
  },
  "sound": {
    "type": "builtin",
    "id": 6,
    "volume": 300
  }
}
```

- `beam`：`Red|Orange|Yellow|Green|Blue|Cyan|Purple|Pink|White|Brown|Grey`（可加 `" Temp"`；基础规则修改中可写 `"None"` 移除光柱）
- `icon`：`<0|1|2> <颜色> <Circle|Diamond|Hexagon|Square|Star|Triangle|Cross|Moon|Raindrop|Kite|Pentagon|UpsideDownHouse>`（`0` 大 / `1` 中 / `2` 小）
- `font`：`fontSize` `1–45`，颜色为 `"R G B A"`（`0–255`）
- `sound`：内置 `{ "type": "builtin", "id": 1..16, "volume": 0..300 }`；自定义音效 `{ "type": "custom", "fileName": "alert.mp3" }`（打包方案包时用 `package pack --sound alert.mp3` 一并带上同名文件）

## 4. 基础规则修改（`BaseOverlay`）模板

先通过 `poe2rf scheme base-rules --base base.filter --query <关键字>` 取得目标块的 `conditions` 与 `baseName`：

```json
{
  "baseName": "NeverSink's filter 2 - 3-STRICT.filter",
  "conditions": [
    "Class == \"Currency\"",
    "BaseType == \"Gold\""
  ],
  "conditionLines": [
    "Class == \"Currency\"",
    "BaseType == \"Gold\"",
    "StackSize >= 2000"
  ],
  "hidden": false,
  "enabled": true,
  "effects": {
    "beam": "None"
  }
}
```

- `conditions`：原有条件行（用于定位基础过滤器里的目标块，不可改动）。
- `conditionLines`：可选，整组替换后的条件行。
- `hidden`：可选，`true` 隐藏 / `false` 显示；省略保持原样。
- `effects`：必填对象（可为 `{}`），仅填写要覆盖的字段。
