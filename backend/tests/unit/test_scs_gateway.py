from app.services.scs_gateway import ScsGateway, normalize_change, normalize_doa


def test_normalize_doa_preserves_gateway_relationship_and_display_fields():
    row = normalize_doa(
        {
            "id": "DOA-1",
            "service_uid": "SVC-1",
            "sales_order": "0009",
            "doa_judge": "是",
            "sugon_sn": "SN-1",
            "problem_batch_number": "2",
            "acceptance_time": "2026-09-01 10:00:00",
            "shipment_date": "2026-08-25",
            "is_5000_company": "true",
        }
    )
    assert row["service_order"] == "SVC-1"
    assert row["sales_order"] == "0009"
    assert row["judgment"] == "是"
    assert row["host_sn"] == "SN-1"
    assert row["repair_count"] == "2"
    assert row["shipment_at"] == "2026-08-25"
    assert row["is_5000_company"] is True


def test_normalize_change_parses_string_boolean_values():
    row = normalize_change(
        {"id": "CHANGE-1", "so_code": "SVC-1", "change_type": "换上-up", "is_revoked": "false"}
    )
    assert row["service_order"] == "SVC-1"
    assert row["is_revoked"] is False


async def test_scs_change_enforces_company_scope_when_gateway_stream_does_not():
    class StreamClient:
        async def request_text(self, *_args, **_kwargs):
            return (
                "id\tso_code\tchange_type\tis_5000_company\n"
                "CHANGE-1\tSVC-1\t换上-up\ttrue\n"
                "CHANGE-2\tSVC-2\t换上-up\tfalse\n"
            )

    rows = await ScsGateway(StreamClient()).all("SCS_CHANGE", company5000="true")

    assert [row["id"] for row in rows] == ["CHANGE-1"]


async def test_scs_doa_stream_handles_quotes_in_detail_problem_without_fallback():
    class StreamClient:
        def __init__(self):
            self.all_view_calls = 0

        async def request_text(self, *_args, **_kwargs):
            return (
                "id\tdoa_code\tservice_uid\tsales_order\tdoa_judge\tdetail_problem\tproblem_conclusion\treview_name\tengineer_uid\n"
                'DOA-1\tKX202609010001\tSH-1\tXNC1\t是\t故障描述："GPU Lost"\tGPU报错\t性能异常\t王泽群\n'
                "DOA-2\tKX202609010002\tSH-2\tXNC2\t是\t硬盘离线\t更换硬盘\t硬件故障\t付东蔚\n"
            )

        async def all_view(self, *_args, **_kwargs):
            self.all_view_calls += 1
            return []

    client = StreamClient()
    rows = await ScsGateway(client).all("SCS_DOA", judgment="是")

    assert client.all_view_calls == 0
    assert [(row["id"], row["detail_problem"], row["engineer"]) for row in rows] == [
        ("DOA-1", '故障描述："GPU Lost"', "王泽群"),
        ("DOA-2", "硬盘离线", "付东蔚"),
    ]


async def test_scs_doa_stream_hydrates_detail_problem_from_legacy_gateway():
    class LegacyStreamClient:
        async def request_text(self, *_args, **_kwargs):
            return (
                "id\tdoa_code\tservice_uid\tsales_order\tdoa_judge\n"
                "DOA-1\tKX202609010001\tSH-1\tXNC1\t是\n"
            )

        async def all_view(self, view_id, **_kwargs):
            assert view_id == "SCS_DOA"
            return [
                {
                    "_id": "DOA-1",
                    "doa_code": "KX202609010001",
                    "detail_problem": "Guest OS Disk Lost",
                    "problem_conclusion": "硬盘报错，更换硬盘",
                    "engineer_uid": "王泽群",
                }
            ]

    rows = await ScsGateway(LegacyStreamClient()).all("SCS_DOA", judgment="是")

    assert rows[0]["detail_problem"] == "Guest OS Disk Lost"
    assert rows[0]["problem_conclusion"] == "硬盘报错，更换硬盘"
    assert rows[0]["engineer"] == "王泽群"
