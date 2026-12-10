import { ObjectId } from 'mongodb';

const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;

/**
 * Converte ids externos de forma estrita. `ObjectId.isValid` aceita qualquer string
 * de 12 bytes, por isso usamos o formato hexadecimal explícito. Id malformado = recurso
 * inexistente (404), sem vazar detalhes de armazenamento.
 */
export function toObjectId(id: string): ObjectId | null {
  return OBJECT_ID_PATTERN.test(id) ? ObjectId.createFromHexString(id) : null;
}
