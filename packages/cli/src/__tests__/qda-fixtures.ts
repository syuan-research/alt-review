import JSZip from "jszip";

export async function interview(firstAnswer = "First speaker explains the fieldwork.") {
  const zip = new JSZip();
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const relBody = (targets: [string, string][]) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${targets.map(
    ([type, target], i) => `<Relationship Id="rId${i}" Type="${rel}/${type}" Target="${target}"/>`,
  ).join("")}</Relationships>`;
  zip.file("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`);
  zip.file("_rels/.rels", relBody([["officeDocument", "word/document.xml"]]));
  zip.file("word/_rels/document.xml.rels", relBody([["styles", "styles.xml"], ["numbering", "numbering.xml"]]));
  zip.file("word/styles.xml", `<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`);
  zip.file("word/numbering.xml", `<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="0">
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>
    <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="◦"/></w:lvl>
    </w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`);
  const paragraph = (text: string, props = "") => `<w:p><w:pPr>${props}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const list = (text: string, level: number) => paragraph(text, `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr>`);
  const row = (cells: string[], header = false) => `<w:tr>${header ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${cells.map(
    (cell) => "<w:tc>" + paragraph(cell) + "</w:tc>",
  ).join("")}</w:tr>`;
  zip.file("word/document.xml", `<w:document xmlns:w="${w}"><w:body>
    ${paragraph("Field interview", '<w:pStyle w:val="Heading1"/>')}
    ${paragraph(firstAnswer)}${paragraph("Second speaker recalls the market.")}
    ${list("Field sites", 0)}${list("Nested market site", 1)}
    <w:tbl>${row(["Site", "Evidence"], true)}${row(["Station", "Recorded observation"])}</w:tbl>
    </w:body></w:document>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

export function syntheticPdf({ shift = 0, empty = false, padding = 0, rotateSecond = false, blankMiddle = false, paper = false, tagged = false } = {}): Buffer {
  const line = (x: number, y: number, value: string) => `1 0 0 1 ${x + shift} ${y} Tm (${value}) Tj\n`;
  const pageA = line(150, 750, "Fieldwork report with a full-width heading") + line(45, 720, "Left column first") + line(320, 720, "Right column first") +
    line(45, 700, "Left column second") + line(320, 700, "Right column second") + line(160, 40, "Fieldwork report footer across the columns");
  const pageB = tagged ? "/P <</MCID 0>> BDC\n" + line(50, 700, "Second tagged") + "EMC\n" +
    "/H1 <</MCID 1>> BDC\n" + line(50, 650, "First tagged") + "EMC\n"
    : paper ? line(150, 755, "Academic paper with a full width header") +
      line(42, 720, "First left") + line(320, 712, "First right") +
      line(42, 700, "Second left") + line(320, 692, "Second right") +
      [650, 631, 612].map((y, row) => Array.from({ length: 8 }, (_, i) =>
        line(40 + i * 71, y, "R" + row + "C" + i)).join("")).join("") +
      line(42, 550, "Bottom left A") + line(320, 542, "Bottom right A") +
      line(42, 530, "Bottom left B") + line(320, 522, "Bottom right B")
    : line(45, 710, "Second page field notes");
  const stream = (text: string) => `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
  const drawing = (content: string) => stream(empty ? "" : "BT /F1 12 Tf\n" + content + "ET");
  const objects = [
    tagged ? "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 8 0 R /MarkInfo << /Marked true >> >>" :
      "<< /Type /Catalog /Pages 2 0 R >>",
    blankMiddle ? "<< /Type /Pages /Kids [3 0 R 8 0 R 4 0 R] /Count 3 >>" :
      "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    ...[6, 7].map((ref) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]
      ${tagged && ref === 7 ? "/StructParents 0" : ""} ${rotateSecond && ref === 7 ? "/Rotate 90" : ""} /Resources << /Font << /F1 5 0 R >> >> /Contents ${ref} 0 R >>`),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    drawing(pageA), drawing(pageB),
    ...(tagged ? [
      "<< /Type /StructTreeRoot /K [9 0 R 10 0 R] /ParentTree 11 0 R >>",
      "<< /Type /StructElem /S /H1 /P 8 0 R /Pg 4 0 R /K 1 >>",
      "<< /Type /StructElem /S /P /P 8 0 R /Pg 4 0 R /K 0 >>",
      "<< /Nums [0 [10 0 R 9 0 R]] >>",
    ] : []),
    ...(blankMiddle ? ["<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>"] : []),
    ...(padding ? [stream(" ".repeat(padding))] : []),
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const start = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return start;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((offset) => String(offset).padStart(10, "0") + " 00000 n \n").join("");
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "ascii");
}
