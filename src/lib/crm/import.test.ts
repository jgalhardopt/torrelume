import { describe, expect, it } from "vitest";

import {
  batchRows,
  collapseDuplicates,
  IMPORT_ROWS_MAX,
  nameKey,
  parseContactsFile,
  parseCsv,
  phoneKey,
  planImport,
  snapshotCutoff,
  type ImportRow,
  type ImportSnapshot,
} from "./import";

/** The contacts file parsers (Google CSV, vCard 3.0/4.0) and the import plan. */

const GOOGLE_HEADER =
  "First Name,Middle Name,Last Name,Nickname,File As,Organization Name,Organization Title,Notes,Labels,E-mail 1 - Label,E-mail 1 - Value,E-mail 2 - Label,E-mail 2 - Value,Phone 1 - Label,Phone 1 - Value";

const rowsOf = (text: string): ImportRow[] => {
  const result = parseContactsFile(text);
  if (!result.ok) throw new Error(result.message);
  return [...result.rows];
};

describe("parseCsv", () => {
  it("reads quoted commas, doubled quotes, line breaks in quotes, CRLF and a last line without one", () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\n"x\ny",2,3\n4,5,6')).toEqual([
      ["a", "b, c", 'say "hi"'],
      ["x\ny", "2", "3"],
      ["4", "5", "6"],
    ]);
  });

  it("skips blank lines", () => {
    expect(parseCsv("a,b\n\n1,2\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });
});

describe("Google Contacts CSV", () => {
  it("reads names, multi-value cells, organisation, notes and labels (BOM, accents)", () => {
    const csv = [
      `﻿${GOOGLE_HEADER}`,
      'Inês,,Conceito,,,"Fennimoor, Lda.",Diretor,"Liga de manhã.\nNunca ao domingo.","* myContacts ::: Clientes ::: Litoral",* Work,ines@fennimoor.example ::: INES@Webmail.example,,,Mobile,+351 912 345 678 ::: 289 000 111',
      ",,,,,,,,,,,,,,",
    ].join("\r\n");
    const result = parseContactsFile(csv);
    expect(result).toMatchObject({ ok: true, format: "google-csv", empty: 1, overLimit: 0 });
    const [row] = rowsOf(csv);
    expect(row).toEqual({
      key: "r1",
      name: "Inês Conceito",
      job_title: "Diretor",
      organization: "Fennimoor, Lda.",
      emails: ["ines@fennimoor.example", "ines@webmail.example"],
      phones: ["+351 912 345 678", "289 000 111"],
      notes: "Liga de manhã.\nNunca ao domingo.",
      tags: ["Clientes", "Litoral"],
      issues: [],
    });
  });

  it("reads the older export (Name, Given Name, Group Membership, Organization 1 - Name)", () => {
    const csv = [
      "Name,Given Name,Family Name,Group Membership,E-mail 1 - Type,E-mail 1 - Value,Phone 1 - Type,Phone 1 - Value,Organization 1 - Name,Organization 1 - Title",
      "Clara Nunes,Clara,Nunes,* My Contacts ::: Fornecedores,* Home,clara@nunes.example,Mobile,00351 913 000 000,Nunes & Filhos,Gerente",
    ].join("\n");
    expect(rowsOf(csv)[0]).toMatchObject({
      name: "Clara Nunes",
      organization: "Nunes & Filhos",
      job_title: "Gerente",
      emails: ["clara@nunes.example"],
      phones: ["+351 913 000 000"],
      tags: ["Fornecedores"],
    });
  });

  it("names a row without a name after its organisation, then its email; drops one with nothing", () => {
    const csv = [
      GOOGLE_HEADER,
      ",,,,,Quinta Nova,,,,,geral@quintanova.example,,,,",
      ",,,,,,,,,,tomas@x.example,,,,",
      ",,,,,,,Só uma nota,,,,,,,",
    ].join("\n");
    const result = parseContactsFile(csv);
    expect(result.ok && result.empty).toBe(1);
    expect(rowsOf(csv).map((r) => r.name)).toEqual(["Quinta Nova", "tomas@x.example"]);
  });

  it("reports what it drops: a bad email, a bad phone, more than five emails", () => {
    const emails = Array.from({ length: 7 }, (_, i) => `p${i}@x.example`).join(" ::: ");
    const csv = [GOOGLE_HEADER, `Tomas,,,,,,,,,,${emails},,não é email,,abc`].join("\n");
    const [row] = rowsOf(csv);
    expect(row!.emails).toHaveLength(5);
    expect(row!.phones).toEqual([]);
    expect(row!.issues).toEqual([
      "Email ignorado (inválido): não é email",
      "2 email(s) além do limite de 5",
      "Telefone ignorado (inválido): abc",
    ]);
  });

  it("refuses a file it does not know", () => {
    expect(parseContactsFile("foo;bar\n1;2")).toEqual({
      ok: false,
      message: expect.stringContaining("Não reconheço"),
    });
    expect(parseContactsFile("﻿  \n")).toEqual({ ok: false, message: "O ficheiro está vazio." });
  });

  it(`reads at most ${IMPORT_ROWS_MAX} contacts and counts the rest`, () => {
    const lines = Array.from(
      { length: IMPORT_ROWS_MAX + 3 },
      (_, i) => `P${i},,,,,,,,,,p${i}@x.example,,,,`,
    );
    const result = parseContactsFile([GOOGLE_HEADER, ...lines].join("\n"));
    expect(result.ok && result.rows.length).toBe(IMPORT_ROWS_MAX);
    expect(result.ok && result.overLimit).toBe(3);
  });

  it("folds two entries with the same email into one (missing fields only)", () => {
    const csv = [
      GOOGLE_HEADER,
      "Tomas,,,,,,,,Clientes,,tomas@fennimoor.example,,,,912 000 001",
      "Tomas C,,,,,Fennimoor,Gerente,Nota,Litoral,,TOMAS@fennimoor.example,,tomas@pessoal.example,,912000002",
    ].join("\n");
    const result = parseContactsFile(csv);
    expect(result.ok && result.duplicates).toBe(1);
    expect(rowsOf(csv)).toEqual([
      expect.objectContaining({
        name: "Tomas",
        organization: "Fennimoor",
        job_title: "Gerente",
        notes: "Nota",
        emails: ["tomas@fennimoor.example", "tomas@pessoal.example"],
        phones: ["912 000 001", "912000002"],
        tags: ["Clientes", "Litoral"],
      }),
    ]);
  });
});

describe("vCard", () => {
  it("reads several cards: 3.0 with groups and types, 4.0 with tel: URIs, folded lines", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "N:Conceito;Inês;;;",
      "FN:Inês Conceito",
      "ORG:Fennimoor Ferries;Operações",
      "TITLE:Gestor",
      "item1.EMAIL;type=INTERNET;type=pref:ines@fennimoor.example",
      "item1.X-ABLabel:_$!<Work>!$_",
      "TEL;type=CELL;type=VOICE;type=pref:+351 912 345 678",
      "TEL;type=WORK:289-000-111",
      "NOTE:Prefere WhatsApp\\, de manhã.\\nNão ligar ao fim de semana.",
      "CATEGORIES:Clientes,Litoral",
      "PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8U",
      " HRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgy",
      "END:VCARD",
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:Clara Nunes da Silva Mor",
      " eira",
      "EMAIL;TYPE=work:clara@nunes.example",
      'TEL;VALUE=uri;TYPE="voice,cell":tel:+351-913-000-000;ext=2',
      "END:VCARD",
    ].join("\r\n");
    const result = parseContactsFile(vcf);
    expect(result).toMatchObject({ ok: true, format: "vcard" });
    expect(rowsOf(vcf)).toEqual([
      {
        key: "r1",
        name: "Inês Conceito",
        job_title: "Gestor",
        organization: "Fennimoor Ferries",
        emails: ["ines@fennimoor.example"],
        phones: ["+351 912 345 678", "289 000 111"],
        notes: "Prefere WhatsApp, de manhã.\nNão ligar ao fim de semana.",
        tags: ["Clientes", "Litoral"],
        issues: [],
      },
      expect.objectContaining({
        name: "Clara Nunes da Silva Moreira",
        emails: ["clara@nunes.example"],
        phones: ["+351 913 000 000"],
      }),
    ]);
  });

  it("decodes quoted-printable as UTF-8 bytes, with soft line breaks", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:2.1",
      "N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Gon=C3=A7alves;Alex;;;",
      "NOTE;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Reuni=C3=A3o na pr=C3=B3xima=",
      " semana =E2=80=94 confirmar.",
      "TEL;CELL:912345678",
      "END:VCARD",
    ].join("\n");
    expect(rowsOf(vcf)[0]).toMatchObject({
      name: "Alex Gonçalves",
      notes: "Reunião na próxima semana — confirmar.",
      phones: ["912345678"],
    });
  });

  it("uses N when there is no FN, and the organisation for a company card", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "N:Silva;Maria;;;",
      "END:VCARD",
      "BEGIN:VCARD",
      "VERSION:3.0",
      "N:;;;;",
      "ORG:Câmara Municipal de Lumeira;",
      "X-ABShowAs:COMPANY",
      "EMAIL:geral@cm-tavira.example",
      "END:VCARD",
    ].join("\n");
    expect(rowsOf(vcf).map((r) => [r.name, r.organization])).toEqual([
      ["Maria Silva", null],
      ["Câmara Municipal de Lumeira", "Câmara Municipal de Lumeira"],
    ]);
  });
});

describe("keys", () => {
  it("ignores accents, case and punctuation in names", () => {
    expect(nameKey("  Fennimoor, Lda. ")).toBe(nameKey("FENNIMOOR LDA"));
    expect(nameKey("Inês Conceito")).toBe("ines conceito");
  });

  it("compares phones by digits, a Portuguese +351 or 00351 ignored", () => {
    expect(phoneKey("+351 912 345 678")).toBe("912345678");
    expect(phoneKey("00351 912345678")).toBe("912345678");
    expect(phoneKey("912 345 678")).toBe("912345678");
    expect(phoneKey("+44 20 7946 0000")).toBe("442079460000");
  });
});

/* -------------------------------------------------------------------------- */

const row = (over: Partial<ImportRow> & { key: string; name: string }): ImportRow => ({
  job_title: null,
  organization: null,
  emails: [],
  phones: [],
  notes: null,
  tags: [],
  issues: [],
  ...over,
});

const SNAPSHOT: ImportSnapshot = {
  contacts: [
    {
      id: "c-tomas",
      name: "Tomas Vidal",
      job_title: null,
      organization_id: null,
      has_notes: true,
      phones: ["912 345 678"],
      emails: ["tomas@fennimoor.example"],
      tags: ["Clientes"],
      created_at: "2026-12-01T10:00:00+00:00",
    },
    {
      id: "c-clara",
      name: "Clara Nunes",
      job_title: "Gerente",
      organization_id: "o-nunes",
      has_notes: false,
      phones: [],
      emails: ["clara@nunes.example"],
      tags: [],
      created_at: "2026-12-01T10:00:00+00:00",
    },
    {
      id: "c-maria",
      name: "Maria Silva",
      job_title: null,
      organization_id: null,
      has_notes: false,
      phones: [],
      emails: [],
      tags: [],
      created_at: "2026-12-01T10:00:00+00:00",
    },
  ],
  organizations: [
    { id: "o-fennimoor", name: "Fennimoor Ferries", domains: ["fennimoor.example"] },
    { id: "o-nunes", name: "Nunes & Filhos", domains: [] },
  ],
};

describe("planImport", () => {
  it("creates a new person with everything, and a new organisation once per name", () => {
    const plan = planImport(
      [
        row({
          key: "r1",
          name: "Zé",
          organization: "Quillfern Sul",
          emails: ["ze@obrassul.example"],
          tags: ["A"],
        }),
        row({ key: "r2", name: "Tó", organization: "QUILLFERN SUL", phones: ["919 000 000"] }),
      ],
      SNAPSHOT,
      { keepTags: true },
    );
    expect(plan.counts).toEqual({ create: 2, merge: 0, unchanged: 0, conflict: 0 });
    expect(plan.newOrganizations).toEqual(["Quillfern Sul"]);
    expect(plan.items[0]!.add).toMatchObject({
      emails: ["ze@obrassul.example"],
      organization: { kind: "new", name: "Quillfern Sul" },
      tags: ["A"],
    });
    expect(plan.items[1]!.add.organization).toEqual({ kind: "new", name: "Quillfern Sul" });
  });

  it("matches by email first, then by phone (+351 ignored), and merges missing fields only", () => {
    const plan = planImport(
      [
        row({
          key: "r1",
          name: "Tomas C.",
          emails: ["tomas@fennimoor.example", "tomas@webmail.example"],
          phones: ["+351 912 345 678", "289 000 111"],
          job_title: "Gestor",
          notes: "não substitui",
          tags: ["clientes", "Litoral"],
        }),
        row({ key: "r2", name: "Outro nome", phones: ["00351912345678"] }),
      ],
      SNAPSHOT,
      { keepTags: true },
    );
    expect(plan.items[0]).toMatchObject({
      action: "merge",
      match: { id: "c-tomas", by: "email" },
      add: {
        emails: ["tomas@webmail.example"],
        phones: ["289 000 111"],
        job_title: "Gestor",
        // Tomas has notes: the owner's are never replaced.
        notes: null,
        // "clientes" is "Clientes" already (case ignored).
        tags: ["Litoral"],
        // The address domain fennimoor.example belongs to Fennimoor.
        organization: { kind: "existing", id: "o-fennimoor", by: "domain" },
      },
    });
    expect(plan.items[1]).toMatchObject({
      action: "unchanged",
      match: { id: "c-tomas", by: "phone" },
    });
  });

  it("finds the organisation by name (accents/case/punctuation ignored) before the domain", () => {
    const plan = planImport(
      [
        row({
          key: "r1",
          name: "Novo",
          organization: "nunes e filhos",
          emails: ["n@fennimoor.example"],
        }),
      ],
      SNAPSHOT,
      { keepTags: false },
    );
    // "nunes e filhos" is not "Nunes & Filhos" → the domain decides.
    expect(plan.items[0]!.add.organization).toMatchObject({ id: "o-fennimoor", by: "domain" });
    const byName = planImport(
      [
        row({
          key: "r1",
          name: "Novo",
          organization: "NUNES & FILHOS",
          emails: ["n@fennimoor.example"],
        }),
      ],
      SNAPSHOT,
      { keepTags: false },
    );
    expect(byName.items[0]!.add.organization).toMatchObject({ id: "o-nunes", by: "name" });
  });

  it("never takes an organisation from a webmail domain", () => {
    const plan = planImport(
      [row({ key: "r1", name: "Novo", emails: ["x@webmail.example"] })],
      { ...SNAPSHOT, organizations: [{ id: "o-bad", name: "Bad", domains: ["gmail.com"] }] },
      { keepTags: false },
    );
    expect(plan.items[0]!.add.organization).toBeNull();
  });

  it("does not import a row whose emails belong to two different people (D2)", () => {
    const plan = planImport(
      [
        row({
          key: "r1",
          name: "Misturado",
          emails: ["tomas@fennimoor.example", "clara@nunes.example"],
        }),
      ],
      SNAPSHOT,
      { keepTags: true },
    );
    expect(plan.items[0]).toMatchObject({
      action: "conflict",
      match: null,
      conflicts: [
        { email: "tomas@fennimoor.example", owner: "Tomas Vidal" },
        { email: "clara@nunes.example", owner: "Clara Nunes" },
      ],
    });
    expect(plan.counts.conflict).toBe(1);
  });

  it("matches by name only when the row has no email and no phone", () => {
    const plan = planImport(
      [
        row({ key: "r1", name: "maria SILVA", notes: "Nova nota" }),
        row({ key: "r2", name: "Maria Silva", emails: ["maria@x.example"] }),
      ],
      SNAPSHOT,
      { keepTags: true },
    );
    expect(plan.items[0]).toMatchObject({
      action: "merge",
      match: { id: "c-maria", by: "name" },
      add: { notes: "Nova nota" },
    });
    expect(plan.items[1]!.action).toBe("create");
  });

  it("leaves the tags out when Alex does not keep them, and keeps the organisation he has", () => {
    const plan = planImport(
      [
        row({
          key: "r1",
          name: "Clara",
          emails: ["clara@nunes.example"],
          organization: "Fennimoor Ferries",
          tags: ["X"],
        }),
      ],
      SNAPSHOT,
      { keepTags: false },
    );
    expect(plan.items[0]!.action).toBe("unchanged");
  });

  it("matches by phone and name only people the preview saw; by email always", () => {
    const later: ImportSnapshot = {
      contacts: [
        ...SNAPSHOT.contacts,
        {
          id: "c-new",
          name: "Zé Novo",
          job_title: null,
          organization_id: null,
          has_notes: false,
          phones: ["919 999 999"],
          emails: ["ze@novo.example"],
          tags: [],
          created_at: "2026-12-11T10:00:00+00:00",
        },
      ],
      organizations: [],
    };
    const rows = [
      row({ key: "r1", name: "Outro", phones: ["919 999 999"] }),
      row({ key: "r2", name: "Zé Novo" }),
      row({ key: "r3", name: "Zé", emails: ["ze@novo.example"] }),
    ];
    const plan = planImport(rows, later, {
      keepTags: false,
      matchCutoff: snapshotCutoff(SNAPSHOT),
    });
    expect(plan.items.map((i) => [i.action, i.match?.by ?? null])).toEqual([
      ["create", null],
      ["create", null],
      ["unchanged", "email"],
    ]);
    expect(snapshotCutoff(later)).toBe("2026-12-11T10:00:00+00:00");
    expect(snapshotCutoff({ contacts: [], organizations: [] })).toBeNull();
    // null: there was nobody, so no phone or name match at all.
    const tomasPhone = row({ key: "r9", name: "Tomas", phones: ["912 345 678"] });
    expect(planImport([tomasPhone], SNAPSHOT, { keepTags: false }).items[0]!.match?.id).toBe(
      "c-tomas",
    );
    expect(
      planImport([tomasPhone], SNAPSHOT, { keepTags: false, matchCutoff: null }).items[0]!.action,
    ).toBe("create");
  });

  it("adds no email past five", () => {
    const full: ImportSnapshot = {
      contacts: [
        {
          ...SNAPSHOT.contacts[1]!,
          emails: ["a1@m.example", "a2@m.example", "a3@m.example", "a4@m.example", "a5@m.example"],
        },
      ],
      organizations: [],
    };
    const plan = planImport(
      [row({ key: "r1", name: "Clara", emails: ["a1@m.example", "a6@m.example"] })],
      full,
      { keepTags: false },
    );
    expect(plan.items[0]!.action).toBe("unchanged");
  });
});

describe("collapseDuplicates and batchRows", () => {
  it("collapses only rows sharing an email", () => {
    const { rows, duplicates } = collapseDuplicates([
      row({ key: "r1", name: "A", phones: ["911 111 111"] }),
      row({ key: "r2", name: "B", phones: ["911 111 111"] }),
    ]);
    expect(duplicates).toBe(0);
    expect(rows).toHaveLength(2);
  });

  it("cuts batches by count and by size", () => {
    expect(batchRows([1, 2, 3, 4, 5], 2).map((b) => b.length)).toEqual([2, 2, 1]);
    const big = "x".repeat(400);
    expect(batchRows([big, big, big], 100, 1000).map((b) => b.length)).toEqual([2, 1]);
  });
});
