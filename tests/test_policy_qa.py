"""Tests for FAISS-backed policy-based Question-Answering."""

from __future__ import annotations

import json

import httpx
from fastapi.testclient import TestClient

from backend.main import app
from backend.policy_qa import (
    NOT_SPECIFIED_MESSAGE,
    answer_from_policy,
    retrieve_relevant_sections_faiss,
)


SAMPLE_POLICY = """# Overview
We respect your privacy and explain our practices below.

## Data Collection
We collect your email address, IP address, and browser type when you sign up.

## Data Retention
We retain your account logs for 90 days after account closure.

## Third-Party Sharing
We do not sell your personal data to third-party advertisers.
"""


def test_faiss_retrieval_finds_relevant_section():
    results = retrieve_relevant_sections_faiss(
        "How long do you retain account logs?",
        SAMPLE_POLICY,
        top_k=2,
    )
    assert len(results) >= 1
    assert results[0].heading == "Data Retention"
    assert "90 days" in results[0].excerpt
    assert results[0].similarity_score > 0.12


def test_unanswered_question_returns_not_specified_without_inventing():
    res = answer_from_policy(
        question="Do you collect cryptocurrency wallet private keys?",
        policy_text=SAMPLE_POLICY,
        use_llm=False,
    )
    assert res.success is True
    assert res.answered_from_policy is False
    assert res.answer == NOT_SPECIFIED_MESSAGE
    assert res.supporting_excerpt == ""
    assert res.retrieved_sections == []


def test_answer_in_selected_language_with_supporting_excerpt():
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        assert "Tamil" in body["messages"][1]["content"]
        assert "<UNTRUSTED_POLICY_EXCERPT>" in body["messages"][1]["content"]
        return httpx.Response(
            200,
            json={
                "message": {
                    "content": json.dumps(
                        {
                            "answered": True,
                            "answer": "கணக்கு மூடப்பட்ட பிறகு உங்கள் கணக்கு பதிவுகள் 90 நாட்களுக்கு வைத்திருக்கப்படும்.",
                        }
                    )
                }
            },
        )

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport) as mock_client:
        res = answer_from_policy(
            question="How long do you retain account logs?",
            language="tamil",
            policy_text=SAMPLE_POLICY,
            use_llm=True,
            client=mock_client,
        )

    assert res.success is True
    assert res.language == "tamil"
    assert res.answered_from_policy is True
    assert "90" in res.answer
    assert "90 days" in res.supporting_excerpt
    assert res.retrieval_backend == "faiss"


def test_website_url_policy_retrieval_and_answering():
    home_html = "<html><body><footer><a href='/privacy'>Privacy Policy</a></footer></body></html>"
    policy_html = (
        "<html><body><main>"
        "<h1>Privacy Policy</h1>"
        "<h2>Location Data</h2>"
        "<p>We collect precise GPS location only while delivery tracking is active.</p>"
        "</main></body></html>"
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/":
            return httpx.Response(200, text=home_html, headers={"content-type": "text/html"})
        if request.url.path == "/privacy":
            return httpx.Response(200, text=policy_html, headers={"content-type": "text/html"})
        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport, follow_redirects=True) as mock_client:
        res = answer_from_policy(
            question="When do you collect GPS location?",
            url="https://delivery.example.com/",
            use_llm=False,
            client=mock_client,
        )

    assert res.success is True
    assert res.source_url == "https://delivery.example.com/privacy"
    assert res.answered_from_policy is True
    assert "precise GPS location" in res.supporting_excerpt


def test_api_policy_qa_endpoint(tmp_path, monkeypatch):
    monkeypatch.setenv("CONSENTGUARD_DB_PATH", str(tmp_path / "test.db"))
    with TestClient(app) as client:
        # Grounded retrieval without LLM
        res = client.post(
            "/api/policy-qa",
            json={
                "question": "Do you sell personal data?",
                "language": "english",
                "policy_text": SAMPLE_POLICY,
                "use_llm": False,
            },
        )
        assert res.status_code == 200
        body = res.json()
        assert body["answered_from_policy"] is True
        assert "do not sell" in body["supporting_excerpt"].lower()

        # Unrelated question -> "Not specified in the policy"
        res_missing = client.post(
            "/api/policy-qa",
            json={
                "question": "What is your refund policy for physical hardware?",
                "language": "english",
                "policy_text": SAMPLE_POLICY,
                "use_llm": False,
            },
        )
        assert res_missing.status_code == 200
        assert res_missing.json()["answer"] == NOT_SPECIFIED_MESSAGE
        assert res_missing.json()["answered_from_policy"] is False
