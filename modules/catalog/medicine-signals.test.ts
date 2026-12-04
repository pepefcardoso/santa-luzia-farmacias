import { describe, expect, it } from "vitest";
import { scanText } from "./medicine-signals";

describe("F2-02: medicine-signals scanText (ADR-006)", () => {
  const POSITIVE_EXAMPLES: readonly string[] = [
    "Xarope para tosse 120 mg",
    "Dipirona 500 mg com 20 comprimidos",
    "Vitamina D3 2000 UI cápsulas",
    "Levotiroxina 50 mcg uso oral",
    "Ibuprofeno gotas suspensão oral",
    "Ampola injetável de complexo B",
    "Antibiótico de amplo espectro",
    "Anti-inflamatório para dor muscular",
    "Analgésico e antitérmico adulto",
    "Antialérgico anti-histamínico",
    "Medicamento tarja vermelha venda sob prescrição",
    "Produto controlado com retenção de receita médica",
    "Princípio ativo registrado com registro MS 1.0000.0001",
    "Este produto cura infecções respiratórias",
    "Fórmula que trata dermatite e previne infecção",
    "Auxilia no diagnóstico clínico de febre",
    "Colírio lubrificante com corticoide",
    "Consulte a posologia na bula antes de usar",
  ];

  const NEGATIVE_EXAMPLES: readonly string[] = [
    "Shampoo 400 ml limpeza suave para uso diário",
    "Perfume 100 ml eau de parfum floral amadeirado",
    "Creme hidratante 200 g pele seca com manteiga de karité",
    "Curativo adesivo transparente caixa com 20 unidades",
    "Máscara de tratamento capilar reconstrução 300 g",
    "Shampoo anticaspa 200 ml controle de oleosidade", // Dermocosméticos policy is enforced via category.requires_review by RT
    "Protetor solar facial FPS 50 toque seco 50 ml",
    "Fralda descartável infantil tamanho G pacote com 48 unidades",
    "Sabonete líquido glicerinado bebê 250 ml",
    "Desodorante aerosol antitranspirante 150 ml",
    "Creme dental branqueador 90 g sabor menta",
    "Fio dental encerado 50 m higiene bucal",
    "Lenços umedecidos suaves sem álcool 48 folhas",
    "Água micelar demaquilante 200 ml pele sensível",
    "Óleo corporal de amêndoas doces 200 ml",
    "Esmalte cremoso vermelho intenso 8 ml",
    "Condicionador nutritivo brilho intenso 350 ml",
    "Loção pós-barba refrescante 100 ml",
  ];

  it("F2-02: flags all >= 15 positive medicine/therapeutic examples", () => {
    expect(POSITIVE_EXAMPLES.length).toBeGreaterThanOrEqual(15);

    for (const sample of POSITIVE_EXAMPLES) {
      const signals = scanText(sample);
      expect(
        signals.length,
        `Expected medicine signal(s) for: "${sample}"`,
      ).toBeGreaterThan(0);
    }
  });

  it("F2-02 AC-3: does not false-positive on >= 15 cosmetic/hygiene negative examples (including curativo and tratamento capilar)", () => {
    expect(NEGATIVE_EXAMPLES.length).toBeGreaterThanOrEqual(15);

    for (const sample of NEGATIVE_EXAMPLES) {
      const signals = scanText(sample);
      expect(
        signals,
        `Expected zero medicine signals for: "${sample}", got ${JSON.stringify(signals)}`,
      ).toHaveLength(0);
    }
  });

  it("F2-02: word boundaries prevent 'cura' matching 'curativo' and 'trata' matching 'tratamento capilar'", () => {
    expect(scanText("Curativo flexível à prova d'água")).toHaveLength(0);
    expect(scanText("Creme de tratamento capilar intensivo 500 g")).toHaveLength(0);
    expect(scanText("Este produto cura a gripe")).not.toHaveLength(0);
    expect(scanText("Loção que trata micose")).not.toHaveLength(0);
  });
});
