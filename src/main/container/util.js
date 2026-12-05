import crypto from 'node:crypto'

/** 生成带前缀的短 id：容器 c_ / 页签 t_ / 分组 g_ / 规则 gr_ 都用它。 */
export const nid = (p) => p + '_' + crypto.randomBytes(4).toString('hex')
