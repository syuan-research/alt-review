"""Optional development checks against pinned REFI schemas and a local QualCoder checkout."""
from __future__ import annotations

import ast
import datetime
import hashlib
import os
from pathlib import Path
from random import randint
import sqlite3
import sys
import tempfile
from types import SimpleNamespace
from zipfile import ZipFile

from lxml import etree

SCHEMAS = {
    "Codebook.xsd": "bc4706a6fdb736cc3248de1753366f2b1f5b13e6828d319cea2874deb7e61b52",
    "Project.xsd": "77608205d5c17c6a60f75e771dd825d8e36eb7db24f8fe7cb86d47e70f83c0f5",
}
NS = "{urn:QDA-XML:project:1.0}"


def validate(document, filename):
    if directory := os.getenv("TRACECRAFT_REFI_XSD_DIR"):
        schema = (Path(directory) / filename).read_bytes()
        assert hashlib.sha256(schema).hexdigest() == SCHEMAS[filename], filename
        etree.XMLSchema(etree.fromstring(schema)).assertValid(document)
        print(filename, "REFI 1.0 OK")


def receiver_methods(path):
    # Execute only the local checkout's importer methods without initializing Qt.
    tree = ast.parse(Path(path).read_text(encoding="utf-8"))
    importer = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == "RefiImport")
    names = {"parse_notes", "load_codings_for_text"}
    methods = [n for n in importer.body if isinstance(n, ast.FunctionDef) and n.name in names]
    namespace = dict(sqlite3=sqlite3, datetime=datetime, randint=randint, _=str)
    exec(compile(ast.Module(body=methods, type_ignores=[]), path, "exec"), namespace)
    return SimpleNamespace(**{name: namespace[name] for name in names})


def verify_receiver(document, directory, path):
    methods = receiver_methods(path)
    db = sqlite3.connect(":memory:")
    db.executescript("""
        CREATE TABLE journal(name, jentry, owner, date);
        CREATE TABLE code_text(cid NOT NULL, fid, seltext, pos0, pos1, owner, memo, date);
        CREATE TABLE annotation(fid, pos0, pos1, memo, owner, date);
    """)
    messages = []
    reader = SimpleNamespace(
        app=SimpleNamespace(conn=db), parent_textedit=messages,
        folder_name=directory, sources_name="/sources", xmlns_version="1.0",
        annotations=[], links=[], users=[dict(u.attrib) for u in document.iter(NS + "User")],
        codes=[dict(cid=i, guid=c.get("guid")) for i, c in enumerate(document.iter(NS + "Code"), 1)],
    )
    journals = methods.parse_notes(reader, document.find(NS + "Notes"))
    entries = dict(db.execute("select name,jentry from journal"))
    assert entries["Free Memo"] == "Study-wide memo."
    assert entries["Code Memo"].startswith("[[quote:")
    assert entries["Segment Memo"] == "Pending review"
    for i, source in enumerate(document.iter(NS + "TextSource", NS + "Representation"), 1):
        filename = source.get("plainTextPath").removeprefix("internal://")
        text = (Path(directory) / "sources" / filename).read_bytes().decode("utf-8")
        for selection in source.findall(NS + "PlainTextSelection"):
            methods.load_codings_for_text(reader, dict(id=i, fulltext=text), selection)
    rows = db.execute("select seltext,memo from code_text").fetchall()
    assert not messages, messages
    assert len(rows) == 8, rows
    assert sum(memo == "Segment analysis" for _, memo in rows) == 2
    assert [text.splitlines() for text, memo in rows if memo == "PDF comment"] == [[
        "Left column first", "Left column second", "Right column first", "Right column second",
    ]]
    assert ("末尾", "") in rows
    print("QualCoder parse_notes:", journals, "journals, load_codings_for_text:", len(rows), "codings OK")
    db.close()


file = Path(sys.argv[1])
if file.suffix == ".qdc":
    validate(etree.parse(str(file)), "Codebook.xsd")
else:
    with ZipFile(file) as archive, tempfile.TemporaryDirectory(dir=file.parent) as folder:
        doc = etree.fromstring(archive.read("project.qde"))
        validate(doc, "Project.xsd")
        if receiver := os.getenv("TRACECRAFT_QUALCODER_REFI"):
            archive.extractall(folder)
            verify_receiver(doc, folder, receiver)
