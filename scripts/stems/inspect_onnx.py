# SPDX-License-Identifier: AGPL-3.0-or-later
"""Print an ONNX model's I/O contract, opset, op histogram and initializer dtypes (CI diagnostics).

Usage: python3 -I scripts/stems/inspect_onnx.py model.onnx [more.onnx ...]
"""
import collections
import sys

import onnx

for path in sys.argv[1:]:
    m = onnx.load(path, load_external_data=False)
    g = m.graph
    print(f"=== {path}")
    print("opsets:", [(o.domain or "ai.onnx", o.version) for o in m.opset_import])
    init_names = {i.name for i in g.initializer}

    def shape(vi):
        dims = vi.type.tensor_type.shape.dim
        return [d.dim_value if d.dim_value else (d.dim_param or "?") for d in dims]

    for vi in g.input:
        if vi.name in init_names:
            continue
        print("input :", vi.name, onnx.TensorProto.DataType.Name(vi.type.tensor_type.elem_type), shape(vi))
    for vi in g.output:
        print("output:", vi.name, onnx.TensorProto.DataType.Name(vi.type.tensor_type.elem_type), shape(vi))
    ops = collections.Counter(n.op_type if not n.domain else f"{n.domain}:{n.op_type}" for n in g.node)
    print(f"nodes: {len(g.node)}")
    print("ops:", dict(sorted(ops.items(), key=lambda kv: -kv[1])))
    dt = collections.Counter(onnx.TensorProto.DataType.Name(i.data_type) for i in g.initializer)
    print("initializer dtypes:", dict(dt))
    casts = collections.Counter()
    for n in g.node:
        if n.op_type == "Cast":
            for a in n.attribute:
                if a.name == "to":
                    casts[onnx.TensorProto.DataType.Name(a.i)] += 1
    print("Cast targets:", dict(casts))
