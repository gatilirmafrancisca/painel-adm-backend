/** Escapa o texto da busca: ele vira regex, e regex vinda do navegador não pode ser executada. */
export const escaparRegex = (texto: string) => texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
