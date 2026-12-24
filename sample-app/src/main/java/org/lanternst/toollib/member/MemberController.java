package org.lanternst.toollib.member;

import java.time.Clock;
import java.time.LocalDate;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/members")
public class MemberController {

    public record CreateMemberRequest(@NotBlank String name) {
    }

    private final MemberRepository members;
    private final Clock clock;

    public MemberController(MemberRepository members, Clock clock) {
        this.members = members;
        this.clock = clock;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public Member create(@Valid @RequestBody CreateMemberRequest request) {
        return members.create(request.name().trim(), LocalDate.now(clock));
    }
}
