#!/usr/bin/env python3
"""Writes the GDTF fixture file for the Art-Net bridge (python -m ko5g.artnet)."""
import os
import uuid
import zipfile
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "fixtures", "daylight-rgb@Ko5G_Sign.gdtf")
IDENTITY = "{1,0,0,0}{0,1,0,0}{0,0,1,0}{0,0,0,1}"

# name, shown as, DMX offsets, [(set name, from value)]
CHANNELS = [
    ("Control1", "Content", "1", [("Unchanged", 0)] + [(f"Spot {i}", i) for i in range(1, 33)] + [("Spot 33+", 33)]),
    ("Control2", "Mode", "2", [("Play", 0), ("Hold frame", 128)]),
    ("Control3", "Frame", "3,4", []),
]


def el(parent, tag, **attributes):
    return ET.SubElement(parent, tag, {k: str(v) for k, v in attributes.items()})


def build() -> bytes:
    root = ET.Element("GDTF", DataVersion="1.2")
    ft = el(root, "FixtureType", Name="Ko5G Sign", ShortName="Ko5G", LongName="Ko5G LED sign via daylight-rgb bridge",
            Manufacturer="daylight-rgb", Description="Switches the stored contents of a Ko5G LED sign",
            FixtureTypeID=str(uuid.uuid5(uuid.NAMESPACE_URL, "https://github.com/henriSchulz/daylight-rgb")).upper(),
            RefFT="", Thumbnail="", CanHaveChildren="Yes")
    defs = el(ft, "AttributeDefinitions")
    el(defs, "ActivationGroups")
    group = el(el(defs, "FeatureGroups"), "FeatureGroup", Name="Control", Pretty="Control")
    el(group, "Feature", Name="Control")
    attributes = el(defs, "Attributes")
    for name, pretty, _, _ in CHANNELS:
        el(attributes, "Attribute", Name=name, Pretty=pretty, Feature="Control.Control", PhysicalUnit="None")
    el(ft, "Wheels")
    el(ft, "PhysicalDescriptions")
    # size is a placeholder for the visualiser (288 x 16 px at 10 mm pitch)
    el(el(ft, "Models"), "Model", Name="Body", PrimitiveType="Cube", Length="2.88", Width="0.05", Height="0.16")
    el(el(ft, "Geometries"), "Geometry", Name="Body", Model="Body", Position=IDENTITY)
    mode = el(el(ft, "DMXModes"), "DMXMode", Name="Standard", Geometry="Body", Description="4 channels")
    channels = el(mode, "DMXChannels")
    for name, pretty, offsets, sets in CHANNELS:
        width = len(offsets.split(","))
        ch = el(channels, "DMXChannel", DMXBreak=1, Offset=offsets, Geometry="Body", Highlight="None",
                InitialFunction=f"Body_{name}.{name}.{pretty}")
        logical = el(ch, "LogicalChannel", Attribute=name, Snap="Yes", Master="None", MibFade=0, DMXChangeTimeLimit=0)
        function = el(logical, "ChannelFunction", Name=pretty, Attribute=name, OriginalAttribute="",
                      DMXFrom=f"0/{width}", Default=f"0/{width}", PhysicalFrom=0, PhysicalTo=256 ** width - 1,
                      RealFade=0, RealAcceleration=0)
        for set_name, value in sets:
            el(function, "ChannelSet", Name=set_name, DMXFrom=f"{value}/{width}", WheelSlotIndex=0)
    el(mode, "Relations")
    el(mode, "FTMacros")
    el(el(ft, "Revisions"), "Revision", Date="2026-11-28T00:00:00", Text="First version", UserID=0)
    el(ft, "FTPresets")
    el(ft, "Protocols")
    ET.indent(root) if hasattr(ET, "indent") else None
    return b'<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n' + ET.tostring(root, encoding="utf-8")


def main():
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("description.xml", build())
    print(OUT)


if __name__ == "__main__":
    main()
