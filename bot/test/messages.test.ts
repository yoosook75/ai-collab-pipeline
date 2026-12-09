import { describe, expect, it } from "vitest";
import { slackify } from "../src/messages.ts";

describe("slackify (AI가 쓴 마크다운 → 슬랙 mrkdwn)", () => {
  it("굵은 글씨 **단어**와 __단어__를 *단어*로 바꾼다", () => {
    expect(slackify("이건 **중요**하고 __이것도__ 중요")).toBe("이건 *중요*하고 *이것도* 중요");
  });

  it("# 제목은 굵은 소제목으로 바꾸고 위에 빈 줄을 둔다", () => {
    expect(slackify("확인해 봤어요.\n## 가능성이 높은 원인\n토큰 만료")).toBe(
      "확인해 봤어요.\n\n*가능성이 높은 원인*\n토큰 만료",
    );
  });

  it("한 줄짜리 굵은 소제목 위에도 빈 줄을 둔다", () => {
    expect(slackify("설명\n**다음 단계**\n내용")).toBe("설명\n\n*다음 단계*\n내용");
  });

  it("목록 항목 사이와 목록 앞에 빈 줄을 넣고, - 글머리는 • 로 바꾼다", () => {
    expect(slackify("두 가지예요.\n- 첫째\n- 둘째\n1. 하나\n2. 둘")).toBe(
      "두 가지예요.\n\n• 첫째\n\n• 둘째\n\n1. 하나\n\n2. 둘",
    );
  });

  it("* 글머리도 • 로 바꾸되 *굵은 글씨*는 건드리지 않는다", () => {
    expect(slackify("* 항목\n*굵게* 문장")).toBe("• 항목\n*굵게* 문장");
  });

  it("빈 줄이 셋 이상 이어지면 하나로 줄이고 앞뒤 공백을 정리한다", () => {
    expect(slackify("\n\n가\n\n\n\n나\n\n")).toBe("가\n\n나");
  });

  it("코드 블록 안은 그대로 둔다", () => {
    const code = "```\n**x**\n- y\n```";
    expect(slackify(`예시\n${code}`)).toBe(`예시\n${code}`);
  });

  it("이미 슬랙 형식인 글은 바뀌지 않는다", () => {
    const ok = "*원인*\n토큰 만료\n\n• 하나\n\n• 둘";
    expect(slackify(ok)).toBe(ok);
  });
});
